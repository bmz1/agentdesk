import { createHash } from "node:crypto"
import { readFileSync, statSync } from "node:fs"
import { resolve, sep } from "node:path"
import { type Citation, type CreateResearchBody, type ResearchItem, shortRef } from "@agentdesk/contracts"
import { type Db, type StoredCitationHash, projects, researchItems as items, timelineEvents, workspaces } from "@agentdesk/db"
import { and, asc, desc, eq, inArray, isNull, like, or, sql } from "drizzle-orm"
import { Context, Effect, Layer } from "effect"
import { BadRequest, NotFound } from "../errors"
import { newId } from "../util"
import { projectStore, requireNode } from "./project-store"
import { append } from "./timeline"

type Row = typeof items.$inferSelect
type Hashes = Array<StoredCitationHash | null>

// ---- content hashing --------------------------------------------------------------
// Staleness compares the content of the cited lines, not file metadata, so a branch switch,
// an atomic editor save or a checkout that leaves the text unchanged does not flag research.

const MISSING = "missing"
const digest = (lines: readonly string[]) => createHash("sha256").update(lines.join("\n")).digest("hex").slice(0, 32)

/** `src/a.ts`, `src/a.ts:12`, `src/a.ts:12-20`, `src/a.ts:12:5`, `src/a.ts#L12-L20`. */
export function parseFileRef(ref: string) {
  const m = /^(.*?)(?::(\d+)(?::\d+)?(?:-L?(\d+))?|#L(\d+)(?:-L?(\d+))?)?$/.exec(ref.trim())!
  const start = Number(m[2] ?? m[4] ?? 0)
  const end = Number(m[3] ?? m[5] ?? start)
  return { path: m[1]!, start, end: Math.max(start, end) }
}

const cache = new Map<string, { key: string; lines: string[] }>()
function readLines(path: string) {
  let key: string
  try {
    const s = statSync(path)
    if (!s.isFile()) return undefined
    key = s.mtimeMs + ":" + s.size + ":" + s.ino
  } catch {
    return undefined
  }
  const hit = cache.get(path)
  if (hit?.key === key) return hit.lines
  const lines = readFileSync(path, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
  if (cache.size > 500) cache.delete(cache.keys().next().value!)
  cache.set(path, { key, lines })
  return lines
}

/** Hash of the cited region, `missing` for a deleted file, or null when the citation is not a file inside the root. */
function hashCitation(root: string, c: Citation): StoredCitationHash | null {
  if (c.kind !== "file") return null
  const { path: rel, start, end } = parseFileRef(c.ref)
  const path = resolve(root, rel)
  if (path !== root && !path.startsWith(root + sep)) return null
  const lines = readLines(path)
  if (!lines) return { hash: MISSING, lines: 0 }
  if (!start) return { hash: digest(lines), lines: 0 }
  return { hash: digest(lines.slice(start - 1, end)), lines: end - start + 1 }
}

/** True when the cited text is still present: at the cited lines, or moved elsewhere in the same file. */
function matches(root: string, c: Citation, baseline: StoredCitationHash) {
  const now = hashCitation(root, c)
  if (!now || now.hash === baseline.hash) return true
  if (now.hash === MISSING || !baseline.lines) return false
  const lines = readLines(resolve(root, parseFileRef(c.ref).path))!
  for (let i = 0; i + baseline.lines <= lines.length; i++) if (digest(lines.slice(i, i + baseline.lines)) === baseline.hash) return true
  return false
}

function rootFor(db: Db, projectId: string, nodeId: string | null) {
  const ws = nodeId
    ? db
        .select()
        .from(workspaces)
        .where(and(eq(workspaces.projectId, projectId), eq(workspaces.nodeId, nodeId), eq(workspaces.cleanupState, "active")))
        .get()
    : undefined
  return ws?.path ?? db.select().from(projects).where(eq(projects.id, projectId)).get()!.repoPath
}

/** Baselines for new evidence. A file missing at capture has no baseline until it appears. */
function baseline(db: Db, projectId: string, nodeId: string | null, citations: readonly Citation[]): Hashes {
  const root = rootFor(db, projectId, nodeId)
  return citations.map((c) => {
    const h = hashCitation(root, c)
    return h && h.hash !== MISSING ? h : null
  })
}

/**
 * Recompute `stale` for every current finding. Stale is derived, not latched: a finding whose cited
 * text comes back (for example after switching back to its branch) is current again. A deleted
 * cited file makes it stale. Returns how many findings changed state.
 */
export function refreshStale(db: Db, projectId: string) {
  let changed = 0
  for (const item of db
    .select()
    .from(items)
    .where(and(eq(items.projectId, projectId), isNull(items.invalidatedAt)))
    .all()) {
    const root = rootFor(db, projectId, item.nodeId)
    let dirty = item.citationHashes?.length !== item.citations.length
    const hashes = (dirty ? baseline(db, projectId, item.nodeId, item.citations) : item.citationHashes!).map((h, i) => {
      if (h) return h
      const now = hashCitation(root, item.citations[i]!)
      if (!now || now.hash === MISSING) return null
      dirty = true
      return now
    })
    const stale = item.citations.some((c, i) => hashes[i] && !matches(root, c, hashes[i]!))
    if (!dirty && stale === item.stale) continue
    db.update(items).set({ citationHashes: hashes, stale }).where(eq(items.id, item.id)).run()
    if (stale !== item.stale) changed++
  }
  return changed
}

// ---- lookups ----------------------------------------------------------------------

export const toResearchItem = ({ citationHashes: _, ...r }: Row): ResearchItem =>
  ({ ...r, ref: shortRef("r", r.id), validFrom: r.validFrom ?? r.createdAt }) as ResearchItem

/** Resolve a full id, an `r:` short ref or a bare id prefix of at least 4 characters. */
export function findResearch(db: Db, projectId: string, ref: string) {
  const exact = db
    .select()
    .from(items)
    .where(and(eq(items.projectId, projectId), eq(items.id, ref)))
    .get()
  if (exact) return exact
  const key = ref.replace(/^r:/, "").replace(/-/g, "").toLowerCase()
  if (key.length < 4 || !/^[0-9a-f]+$/.test(key)) return undefined
  const rows = db
    .select()
    .from(items)
    .where(and(eq(items.projectId, projectId), like(items.id, key.slice(0, 8) + "%")))
    .all()
    .filter((r) => r.id.replace(/-/g, "").startsWith(key))
  if (rows.length > 1) throw new BadRequest({ message: "Ambiguous research reference " + ref })
  return rows[0]
}
const requireCurrent = (db: Db, projectId: string, ref: string) => {
  const row = findResearch(db, projectId, ref)
  if (!row) throw new NotFound({ entity: "research", id: ref })
  if (row.invalidatedAt) throw new BadRequest({ message: shortRef("r", row.id) + " is no longer current" })
  return row
}

/** Every version connected to `item` through `superseded_by`, oldest first. */
export function researchHistory(db: Db, projectId: string, item: Row) {
  const seen = new Map<string, Row>([[item.id, item]])
  const queue = [item]
  while (queue.length) {
    const r = queue.pop()!
    const linked = db
      .select()
      .from(items)
      .where(
        and(eq(items.projectId, projectId), or(eq(items.supersededBy, r.id), r.supersededBy ? eq(items.id, r.supersededBy) : undefined))
      )
      .all()
    for (const l of linked.filter((l) => !seen.has(l.id))) {
      seen.set(l.id, l)
      queue.push(l)
    }
  }
  return [...seen.values()].sort((a, b) => (a.validFrom ?? a.createdAt).localeCompare(b.validFrom ?? b.createdAt)).map(toResearchItem)
}

export const eventsCiting = (db: Db, projectId: string, ref: string, limit = 20) =>
  db
    .select()
    .from(timelineEvents)
    .where(and(eq(timelineEvents.projectId, projectId), like(timelineEvents.citations, '%"' + ref + '"%')))
    .orderBy(desc(timelineEvents.id))
    .limit(limit)
    .all()

// ---- writes -----------------------------------------------------------------------

function invalidate(db: Db, projectId: string, row: Row, at: string, reason: string, supersededBy: string | null) {
  db.update(items).set({ invalidatedAt: at, supersededBy, invalidationReason: reason, updatedAt: at }).where(eq(items.id, row.id)).run()
  append(db, projectId, {
    actor: "steward",
    kind: supersededBy ? "research_superseded" : "research_retired",
    nodeId: row.nodeId,
    title: row.title,
    detail: reason,
    citations: [
      { kind: "memory", ref: shortRef("r", row.id) },
      ...(supersededBy ? [{ kind: "memory" as const, ref: shortRef("r", supersededBy) }] : [])
    ]
  })
}

export type SaveMode = "insert" | "upsert" | "deduplicate"
type SaveBody = CreateResearchBody & { readonly supersedes?: ReadonlyArray<string> }

/**
 * Record a finding. A finding never overwrites another: a new version is inserted and the
 * versions it replaces get `invalidated_at` and `superseded_by`, so history stays queryable.
 * - insert: always a new finding (plus any explicit `supersedes`).
 * - upsert: a current finding with the same title and node is superseded, or re-confirmed if identical.
 * - deduplicate: an identical current finding is kept and nothing is written.
 * Returns undefined when nothing changed.
 */
export function saveResearch(db: Db, projectId: string, b: SaveBody, mode: SaveMode = "insert") {
  if (!b.citations.length || b.citations.some((c) => !c.ref.trim())) throw new BadRequest({ message: "Research requires citations" })
  const nodeId = b.nodeId ?? null
  if (nodeId !== null) requireNode(db, projectId, nodeId)
  const at = new Date().toISOString()
  const replaced = new Map((b.supersedes ?? []).map((ref) => [ref, requireCurrent(db, projectId, ref)]))
  if (mode !== "insert") {
    const same = db
      .select()
      .from(items)
      .where(
        and(
          eq(items.projectId, projectId),
          eq(items.title, b.title),
          nodeId ? eq(items.nodeId, nodeId) : isNull(items.nodeId),
          isNull(items.invalidatedAt)
        )
      )
      .all()
    const identical = same.find((r) => r.finding === b.finding && JSON.stringify(r.citations) === JSON.stringify(b.citations))
    if (identical) {
      if (mode === "upsert" && identical.stale) confirmResearch(db, projectId, identical.id, at)
      return undefined
    }
    if (mode === "upsert") for (const r of same) replaced.set(r.id, r)
  }
  const { supersedes: _, ...fields } = b
  const row = db
    .insert(items)
    .values({
      ...fields,
      id: newId(),
      projectId,
      nodeId,
      citations: [...b.citations],
      stale: false,
      citationHashes: baseline(db, projectId, nodeId, b.citations),
      validFrom: at,
      createdAt: at,
      updatedAt: at
    })
    .returning()
    .get()
  const ref = shortRef("r", row.id)
  for (const old of replaced.values()) invalidate(db, projectId, old, at, "Superseded by " + ref, row.id)
  return toResearchItem(row)
}

export function retireResearch(db: Db, projectId: string, ref: string, reason: string, at = new Date().toISOString()) {
  invalidate(db, projectId, requireCurrent(db, projectId, ref), at, reason, null)
}

/** A Steward re-checked the finding against current code: take new baselines and clear `stale`. */
export function confirmResearch(db: Db, projectId: string, ref: string, at = new Date().toISOString()) {
  const row = requireCurrent(db, projectId, ref)
  db.update(items)
    .set({ citationHashes: baseline(db, projectId, row.nodeId, row.citations), stale: false, verifiedAt: at })
    .where(eq(items.id, row.id))
    .run()
}

export function listResearch(db: Db, projectId: string, q?: string, history = false) {
  refreshStale(db, projectId)
  const query = q
    ?.trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => '"' + w.replaceAll('"', '""') + '"')
    .join(" ")
  return db
    .select()
    .from(items)
    .where(
      and(
        eq(items.projectId, projectId),
        history ? undefined : isNull(items.invalidatedAt),
        query ? sql`rowid IN (SELECT rowid FROM research_fts WHERE research_fts MATCH ${query})` : undefined
      )
    )
    .orderBy(asc(sql`${items.invalidatedAt} IS NOT NULL`), desc(items.updatedAt), items.id)
    .all()
    .map(toResearchItem)
}

export const currentResearchByIds = (db: Db, projectId: string, ids: string[]) =>
  ids.length
    ? db
        .select()
        .from(items)
        .where(and(eq(items.projectId, projectId), inArray(items.id, ids), isNull(items.invalidatedAt)))
        .all()
    : []

const make = Effect.gen(function* () {
  const run = yield* projectStore
  const save = (id: string, b: SaveBody) =>
    run(
      id,
      (db) => {
        const row = saveResearch(db, id, b)!
        append(db, id, {
          actor: "user",
          kind: "research_captured",
          title: b.title,
          nodeId: b.nodeId,
          citations: [{ kind: "memory", ref: row.ref }, ...b.citations],
          detail: b.finding
        })
        return row
      },
      ["research", "timeline"]
    )
  return {
    save,
    /** Editing a finding records a new version that supersedes the old one. */
    revise: (id: string, itemId: string, b: CreateResearchBody) => save(id, { ...b, supersedes: [itemId] }),
    retire: (id: string, itemId: string, reason: string) =>
      run(id, (db) => retireResearch(db, id, itemId, reason), ["research", "timeline"]),
    list: (id: string, q?: string, history = false) => run(id, (db) => listResearch(db, id, q, history)),
    remove: (id: string, itemId: string) =>
      run(
        id,
        (db) => {
          const row = findResearch(db, id, itemId)
          if (!row) throw new NotFound({ entity: "research", id: itemId })
          db.update(items).set({ supersededBy: null }).where(eq(items.supersededBy, row.id)).run()
          db.delete(items).where(eq(items.id, row.id)).run()
        },
        ["research"]
      )
  }
})
export class Research extends Context.Service<Research, Effect.Success<typeof make>>()("agentdesk/Research") {
  static layer = Layer.effect(Research, make)
}
