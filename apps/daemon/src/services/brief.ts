import { type BriefItem, type BriefOp, shortRef } from "@agentdesk/contracts"
import { type Db, briefItems as items, projects } from "@agentdesk/db"
import { and, asc, eq, isNull, like } from "drizzle-orm"
import { BadRequest, NotFound } from "../errors"
import { newId } from "../util"
import { append } from "./timeline"

type Row = typeof items.$inferSelect
export const toBriefItem = (r: Row): BriefItem => ({ ...r, ref: shortRef("b", r.id) })

/** ACE-style pruning: an item reported as misleading more often than helpful is dropped by consolidation. */
export const isHarmful = (r: Pick<Row, "helpful" | "harmful">) => r.harmful >= 2 && r.harmful > r.helpful

export function currentBrief(db: Db, projectId: string) {
  return db
    .select()
    .from(items)
    .where(and(eq(items.projectId, projectId), isNull(items.removedAt)))
    .orderBy(asc(items.sortOrder), asc(items.createdAt), asc(items.id))
    .all()
}

export function listBrief(db: Db, projectId: string, all = false) {
  return (
    all
      ? db
          .select()
          .from(items)
          .where(eq(items.projectId, projectId))
          .orderBy(asc(items.sortOrder), asc(items.createdAt), asc(items.id))
          .all()
      : currentBrief(db, projectId)
  ).map(toBriefItem)
}

/** Resolve a full id, a `b:` short ref or a bare id prefix of at least 4 characters to one brief item. */
export function findBriefItem(db: Db, projectId: string, ref: string) {
  const key = ref.replace(/^b:/, "").replace(/-/g, "")
  const exact = db
    .select()
    .from(items)
    .where(and(eq(items.projectId, projectId), eq(items.id, ref)))
    .get()
  if (exact) return exact
  if (key.length < 4 || !/^[0-9a-f]+$/i.test(key)) return undefined
  const rows = db
    .select()
    .from(items)
    .where(and(eq(items.projectId, projectId), like(items.id, key.slice(0, 8).toLowerCase() + "%")))
    .all()
    .filter((r) => r.id.replace(/-/g, "").startsWith(key.toLowerCase()))
  if (rows.length > 1) throw new BadRequest({ message: "Ambiguous brief reference " + ref })
  return rows[0]
}

/** Keep `projects.brief` as the rendered text of the current items so plain readers keep working. */
export function renderBrief(db: Db, projectId: string, at: string) {
  const brief = currentBrief(db, projectId)
    .map((r) => r.text)
    .join("\n")
  db.update(projects).set({ brief, updatedAt: at }).where(eq(projects.id, projectId)).run()
  return brief
}

/**
 * Apply itemized edits. Each op touches one item, so repeated digests cannot erode detail
 * the way a full rewrite does (ACE's "context collapse"). Returns the number of changes.
 */
export function applyBriefOps(db: Db, projectId: string, ops: ReadonlyArray<BriefOp>, actor: "steward" | "user", at: string) {
  let count = 0
  const changed: string[] = []
  for (const op of ops) {
    if (op.op === "add") {
      const text = op.text.trim()
      if (currentBrief(db, projectId).some((r) => r.text === text)) continue
      const last = currentBrief(db, projectId).at(-1)
      const row = db
        .insert(items)
        .values({ id: newId(), projectId, text, sortOrder: (last?.sortOrder ?? -1) + 1, createdAt: at, updatedAt: at })
        .returning()
        .get()
      changed.push("+ " + shortRef("b", row.id) + " " + text)
      count++
      continue
    }
    const row = findBriefItem(db, projectId, op.id)
    if (!row || row.removedAt) throw new NotFound({ entity: "brief item", id: op.id })
    const ref = shortRef("b", row.id)
    if (op.op === "update") {
      if (row.text === op.text.trim()) continue
      db.update(items).set({ text: op.text.trim(), updatedAt: at }).where(eq(items.id, row.id)).run()
      changed.push("~ " + ref + " " + op.text.trim() + " (was: " + row.text + ")")
    } else if (op.op === "remove") {
      db.update(items).set({ removedAt: at, removedReason: op.reason, updatedAt: at }).where(eq(items.id, row.id)).run()
      changed.push("- " + ref + " " + row.text + " (" + op.reason + ")")
    } else {
      db.update(items)
        .set(op.verdict === "helpful" ? { helpful: row.helpful + 1 } : { harmful: row.harmful + 1 })
        .where(eq(items.id, row.id))
        .run()
    }
    count++
  }
  if (changed.length) {
    renderBrief(db, projectId, at)
    append(db, projectId, {
      actor,
      kind: "brief_updated",
      title: "Brief updated (" + changed.length + (changed.length === 1 ? " item)" : " items)"),
      detail: changed.join("\n"),
      citations: changed.map((line) => ({ kind: "memory" as const, ref: line.slice(2).split(" ")[0]! }))
    })
  }
  return count
}

/** Split free text into brief items: one per non-empty line, without list markers. */
export const briefLines = (text: string) =>
  text
    .split("\n")
    .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "").trim())
    .filter(Boolean)

/**
 * A person edited the brief as text. Keep items whose text is unchanged (with their ids and
 * counters), remove the rest and add new lines, so history stays item-level. Returns the new brief.
 */
export function replaceBrief(db: Db, projectId: string, text: string, at: string) {
  const lines = briefLines(text)
  const current = currentBrief(db, projectId)
  const ops: BriefOp[] = [
    ...current.filter((r) => !lines.includes(r.text)).map((r) => ({ op: "remove" as const, id: r.id, reason: "Edited by user" })),
    ...lines.filter((l) => !current.some((r) => r.text === l)).map((l) => ({ op: "add" as const, text: l }))
  ]
  applyBriefOps(db, projectId, ops, "user", at)
  const keep = currentBrief(db, projectId)
  lines.forEach((l, i) => {
    const row = keep.find((r) => r.text === l)
    if (row && row.sortOrder !== i) db.update(items).set({ sortOrder: i }).where(eq(items.id, row.id)).run()
  })
  return renderBrief(db, projectId, at)
}
