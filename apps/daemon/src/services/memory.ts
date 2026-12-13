import { type BriefOp, type MemoryRecord, shortRef, type TimelineEvent } from "@agentdesk/contracts"
import { type Db, nodeEdges, projectNodes, researchItems, timelineEvents } from "@agentdesk/db"
import { and, desc, eq, like, or } from "drizzle-orm"
import { Context, Effect, Layer } from "effect"
import { BadRequest, NotFound } from "../errors"
import { applyBriefOps, findBriefItem, listBrief, toBriefItem } from "./brief"
import { projectStore } from "./project-store"
import { eventsCiting, findResearch, refreshStale, researchHistory, toResearchItem } from "./research"

export function findNode(db: Db, projectId: string, ref: string) {
  const exact = db
    .select()
    .from(projectNodes)
    .where(and(eq(projectNodes.projectId, projectId), eq(projectNodes.id, ref)))
    .get()
  if (exact) return exact
  const key = ref.replace(/^n:/, "").replace(/-/g, "").toLowerCase()
  if (key.length < 4 || !/^[0-9a-f]+$/.test(key)) return undefined
  const rows = db
    .select()
    .from(projectNodes)
    .where(and(eq(projectNodes.projectId, projectId), like(projectNodes.id, key.slice(0, 8) + "%")))
    .all()
    .filter((r) => r.id.replace(/-/g, "").startsWith(key))
  if (rows.length > 1) throw new BadRequest({ message: "Ambiguous node reference " + ref })
  return rows[0]
}

/**
 * Open one memory item by reference: `r:` research, `b:` brief item, `n:` node, or an unprefixed
 * id or id prefix (tried in that order). This is the "details" step after search and timeline.
 */
export function memoryRecord(db: Db, projectId: string, ref: string): MemoryRecord {
  const kind = /^([brn]):/.exec(ref)?.[1]
  if (!kind || kind === "r") {
    refreshStale(db, projectId)
    const row = findResearch(db, projectId, ref)
    if (row) {
      const history = researchHistory(db, projectId, row)
      const refs = history.map((h) => h.ref)
      const timeline = refs.flatMap((r) => eventsCiting(db, projectId, r)).filter((e, i, all) => all.findIndex((x) => x.id === e.id) === i)
      return { kind: "research", item: toResearchItem(row), history, timeline: timeline.sort((a, b) => b.id - a.id) as TimelineEvent[] }
    }
  }
  if (!kind || kind === "b") {
    const row = findBriefItem(db, projectId, ref)
    if (row)
      return { kind: "brief", item: toBriefItem(row), timeline: eventsCiting(db, projectId, shortRef("b", row.id)) as TimelineEvent[] }
  }
  if (!kind || kind === "n") {
    const node = findNode(db, projectId, ref)
    if (node) {
      const edges = db
        .select()
        .from(nodeEdges)
        .where(and(eq(nodeEdges.projectId, projectId), or(eq(nodeEdges.fromNodeId, node.id), eq(nodeEdges.toNodeId, node.id))))
        .all()
      const research = db
        .select()
        .from(researchItems)
        .where(and(eq(researchItems.projectId, projectId), eq(researchItems.nodeId, node.id)))
        .orderBy(desc(researchItems.updatedAt))
        .all()
        .map(toResearchItem)
      const timeline = db
        .select()
        .from(timelineEvents)
        .where(and(eq(timelineEvents.projectId, projectId), eq(timelineEvents.nodeId, node.id)))
        .orderBy(desc(timelineEvents.id))
        .limit(20)
        .all()
      return { kind: "node", item: node, edges, research, timeline } as MemoryRecord
    }
  }
  throw new NotFound({ entity: "memory item", id: ref })
}

const make = Effect.gen(function* () {
  const run = yield* projectStore
  return {
    brief: (id: string, all = false) => run(id, (db) => listBrief(db, id, all)),
    editBrief: (id: string, ops: ReadonlyArray<BriefOp>) =>
      run(
        id,
        (db) => {
          applyBriefOps(db, id, ops, "user", new Date().toISOString())
          return listBrief(db, id)
        },
        ["brief", "projects", "timeline"]
      ),
    get: (id: string, ref: string) => run(id, (db) => memoryRecord(db, id, ref))
  }
})
export class Memory extends Context.Service<Memory, Effect.Success<typeof make>>()("agentdesk/Memory") {
  static layer = Layer.effect(Memory, make)
}
