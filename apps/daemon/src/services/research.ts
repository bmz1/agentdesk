import { statSync } from "node:fs"
import { resolve, sep } from "node:path"
import type { Citation, CreateResearchBody } from "@agentdesk/contracts"
import { type Db, projects, researchItems as items, workspaces } from "@agentdesk/db"
import { and, desc, eq, isNull, sql } from "drizzle-orm"
import { Context, Effect, Layer } from "effect"
import { BadRequest, NotFound } from "../errors"
import { newId } from "../util"
import { projectStore, requireNode } from "./project-store"
import { append } from "./timeline"

function stamps(db: Db, id: string, nodeId: string | null, citations: readonly Citation[]) {
  const ws = nodeId
    ? db
        .select()
        .from(workspaces)
        .where(and(eq(workspaces.projectId, id), eq(workspaces.nodeId, nodeId), eq(workspaces.cleanupState, "active")))
        .get()
    : undefined
  const root = ws?.path ?? db.select().from(projects).where(eq(projects.id, id)).get()!.repoPath
  return JSON.stringify(
    citations
      .filter((c) => c.kind === "file")
      .map((c) => {
        const path = resolve(root, c.ref.replace(/(:\d+(:\d+)?|#L\d+)(-L?\d+)?$/, ""))
        if (!path.startsWith(root + sep)) return null
        try {
          const s = statSync(path)
          return [s.mtimeMs, s.size, s.ino]
        } catch {
          return null
        }
      })
  )
}
export function flagStale(db: Db, id: string) {
  let changed = 0
  for (const item of db
    .select()
    .from(items)
    .where(and(eq(items.projectId, id), eq(items.stale, false)))
    .all()) {
    const fileStamps = stamps(db, id, item.nodeId, item.citations)
    if (fileStamps === item.fileStamps) continue
    const stale = item.fileStamps !== null
    db.update(items).set({ fileStamps, stale }).where(eq(items.id, item.id)).run()
    if (stale) changed++
  }
  return changed
}
export function saveResearch(
  db: Db,
  projectId: string,
  b: CreateResearchBody,
  id?: string,
  mode: "insert" | "upsert" | "deduplicate" = "insert"
) {
  if (!b.citations.length || b.citations.some((c) => !c.ref.trim())) throw new BadRequest({ message: "Research requires citations" })
  const nodeId = b.nodeId ?? null
  if (nodeId !== null) requireNode(db, projectId, nodeId)
  const updatedAt = new Date().toISOString()
  const data = {
    ...b,
    projectId,
    nodeId,
    citations: [...b.citations],
    stale: false,
    fileStamps: stamps(db, projectId, nodeId, b.citations),
    updatedAt
  }
  if (mode !== "insert") {
    const match = db
      .select()
      .from(items)
      .where(
        and(
          eq(items.projectId, projectId),
          eq(items.title, b.title),
          nodeId ? eq(items.nodeId, nodeId) : isNull(items.nodeId),
          mode === "deduplicate"
            ? and(eq(items.finding, b.finding), eq(items.citations, data.citations), eq(items.stale, false))
            : undefined
        )
      )
      .get()
    if (match && mode === "deduplicate") return undefined
    id = match?.id
  }
  const row = id
    ? db
        .update(items)
        .set(data)
        .where(and(eq(items.projectId, projectId), eq(items.id, id)))
        .returning()
        .get()
    : db
        .insert(items)
        .values({ ...data, id: newId(), createdAt: updatedAt })
        .returning()
        .get()
  if (!row) throw new NotFound({ entity: "research", id: id! })
  return publicItem(row)
}
function publicItem({ fileStamps: _, ...item }: typeof items.$inferSelect) {
  return item
}
const make = Effect.gen(function* () {
  const run = yield* projectStore
  const save = (id: string, b: CreateResearchBody, itemId?: string) =>
    run(
      id,
      (db) => {
        const row = saveResearch(db, id, b, itemId)
        append(db, id, {
          actor: "user",
          kind: "research_captured",
          title: b.title,
          nodeId: b.nodeId,
          citations: b.citations,
          detail: b.finding
        })
        return row
      },
      ["research", "timeline"]
    )
  return {
    save,
    list: (id: string, q?: string) =>
      run(id, (db) => {
        flagStale(db, id)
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
              eq(items.projectId, id),
              query ? sql`rowid IN (SELECT rowid FROM research_fts WHERE research_fts MATCH ${query})` : undefined
            )
          )
          .orderBy(desc(items.updatedAt), items.id)
          .all()
          .map(publicItem)
      }),
    remove: (id: string, itemId: string) =>
      run(
        id,
        (db) => {
          if (
            !db
              .delete(items)
              .where(and(eq(items.id, itemId), eq(items.projectId, id)))
              .run().changes
          )
            throw new NotFound({ entity: "research", id: itemId })
        },
        ["research"]
      )
  }
})
export class Research extends Context.Service<Research, Effect.Success<typeof make>>()("agentdesk/Research") {
  static layer = Layer.effect(Research, make)
}
