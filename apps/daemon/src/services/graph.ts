import type { CreateEdgeBody, CreateNodeBody, UpdateNodeBody, ProjectGraph, StewardPatch } from "@agentdesk/contracts"
import { type Db, nodeEdges as edges, projectNodes as nodes, workspaces } from "@agentdesk/db"
import { and, eq } from "drizzle-orm"
import { Context, Effect, Layer } from "effect"
import { BadRequest, NotFound } from "../errors"
import { newId } from "../util"
import { projectStore, requireNode } from "./project-store"
import { append } from "./timeline"

// Orient prerequisites toward dependent tasks, regardless of the stored relation.
const direction = (e: { relation: string; fromNodeId: string; toNodeId: string }): [string, string] =>
  e.relation === "depends_on" || e.relation === "forked_from" ? [e.toNodeId, e.fromNodeId] : [e.fromNodeId, e.toNodeId]
export function graph(db: Db, projectId: string): ProjectGraph {
  const list = db.select().from(nodes).where(eq(nodes.projectId, projectId)).orderBy(nodes.sortOrder, nodes.createdAt, nodes.id).all()
  const links = db.select().from(edges).where(eq(edges.projectId, projectId)).orderBy(edges.createdAt, edges.id).all()
  const done = new Set(list.filter((n) => ["done", "merged"].includes(n.status)).map((n) => n.id))
  const blocked = new Set<string>()
  for (const e of links) {
    if (!["depends_on", "blocks"].includes(e.relation)) continue
    const [before, after] = direction(e)
    if (!done.has(before)) blocked.add(after)
  }
  return {
    projectId,
    nodes: list,
    edges: links,
    unblockedTaskIds: list
      .filter((n) => n.kind === "task" && ["open", "ready", "active"].includes(n.status) && !blocked.has(n.id))
      .map((n) => n.id)
  } as ProjectGraph
}
const edgeKey = (id: string, b: CreateEdgeBody) =>
  and(eq(edges.projectId, id), eq(edges.fromNodeId, b.fromNodeId), eq(edges.toNodeId, b.toNodeId), eq(edges.relation, b.relation))
export function addEdge(db: Db, projectId: string, b: CreateEdgeBody) {
  const [from, to] = direction(b)
  requireNode(db, projectId, from)
  requireNode(db, projectId, to)
  const existing = db.select().from(edges).where(edgeKey(projectId, b)).get()
  if (existing) return existing
  const next = new Map<string, string[]>()
  for (const edge of db.select().from(edges).where(eq(edges.projectId, projectId)).all()) {
    const [a, z] = direction(edge)
    const children = next.get(a) ?? []
    children.push(z)
    next.set(a, children)
  }
  const seen = new Set([to])
  for (const id of seen) {
    if (id === from) throw new BadRequest({ message: "Edge would create a cycle" })
    for (const child of next.get(id) ?? []) seen.add(child)
  }
  return db
    .insert(edges)
    .values({ ...b, id: newId(), projectId, createdAt: new Date().toISOString() })
    .returning()
    .get()
}
type PatchNode = NonNullable<StewardPatch["upsertNodes"]>[number]
export function saveNode(db: Db, projectId: string, b: CreateNodeBody | PatchNode | UpdateNodeBody, id?: string) {
  const prev = id !== undefined ? requireNode(db, projectId, id) : undefined
  const { kind, title, status, outcomeReason, summary, harness, externalRef, sortOrder } = { ...prev, ...b }
  if (!kind || !title?.trim()) throw new BadRequest({ message: "Missing node kind or title" })
  if ((kind === "dead_end" || status === "dead_end") && !outcomeReason?.trim())
    throw new BadRequest({ message: "Dead ends require an outcome reason" })
  const updatedAt = new Date().toISOString()
  const data = { projectId, title, kind, status, outcomeReason, summary, harness, externalRef, sortOrder, updatedAt }
  const node = prev
    ? db.update(nodes).set(data).where(eq(nodes.id, prev.id)).returning().get()
    : db
        .insert(nodes)
        .values({ ...data, id: newId(), createdAt: updatedAt })
        .returning()
        .get()
  if ("parentId" in b && b.parentId !== undefined) {
    db.delete(edges)
      .where(and(eq(edges.toNodeId, node.id), eq(edges.relation, "parent")))
      .run()
    if (b.parentId !== null) addEdge(db, projectId, { fromNodeId: b.parentId, toNodeId: node.id, relation: "parent" })
  }
  return node
}

const make = Effect.gen(function* () {
  const run = yield* projectStore
  const save = (id: string, b: CreateNodeBody | UpdateNodeBody, nodeId?: string) =>
    run(
      id,
      (db) => {
        const node = saveNode(db, id, b, nodeId)
        append(db, id, { actor: "user", kind: "task_updated", nodeId: node.id, title: node.title, detail: node.status })
        return node
      },
      ["graph", "timeline"]
    )
  return {
    get: (id: string) => run(id, (db) => graph(db, id)),
    create: (id: string, b: CreateNodeBody) => save(id, b),
    update: (id: string, nodeId: string, b: UpdateNodeBody) => save(id, b, nodeId),
    remove: (id: string, nodeId: string) =>
      run(
        id,
        (db) => {
          requireNode(db, id, nodeId)
          db.update(workspaces).set({ nodeId: null }).where(eq(workspaces.nodeId, nodeId)).run()
          db.delete(nodes).where(eq(nodes.id, nodeId)).run()
        },
        ["graph", "research", "sessions"]
      ),
    addEdge: (id: string, b: CreateEdgeBody) => run(id, (db) => addEdge(db, id, b), ["graph"]),
    removeEdge: (id: string, b: CreateEdgeBody) =>
      run(
        id,
        (db) => {
          if (!db.delete(edges).where(edgeKey(id, b)).run().changes) throw new NotFound({ entity: "edge", id: b.fromNodeId })
        },
        ["graph"]
      )
  }
})
export class Graph extends Context.Service<Graph, Effect.Success<typeof make>>()("agentdesk/Graph") {
  static layer = Layer.effect(Graph, make)
}
