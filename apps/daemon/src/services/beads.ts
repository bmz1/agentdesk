import { existsSync } from "node:fs"
import { join } from "node:path"
import type { BeadsStatus, BeadsSyncResult, NodeKind, NodeStatus, Project } from "@agentdesk/contracts"
import { type Db, nodeEdges as edges, projectNodes as nodes } from "@agentdesk/db"
import { findExecutable, runCommand } from "@agentdesk/harness-core"
import { and, eq, gte, inArray, like } from "drizzle-orm"
import { Context, Effect, Layer } from "effect"
import { ChildProcessSpawner } from "effect/process"
import { BadRequest } from "../errors"
import { addEdge, saveNode } from "./graph"
import { projectStore } from "./project-store"
import { Projects } from "./projects"
import { append } from "./timeline"

/**
 * Optional bridge to Beads (`bd`, or the Rust port `br`). Beads owns task items, their dependencies and
 * ready state; AgentDesk mirrors them into the graph as `beads:<id>` task nodes and never writes research,
 * sources, comparisons, sessions or timeline into `.beads/`.
 */

export const BEADS_PREFIX = "beads:"
const BINARIES = ["bd", "br"] as const

export interface BeadsIssue {
  readonly id: string
  readonly title: string
  readonly description: string
  readonly status: string
  readonly issueType: string
  readonly closeReason: string | null
  readonly parent: string | null
  readonly deps: ReadonlyArray<{ readonly on: string; readonly type: string }>
}

const BLOCKING = new Set(["blocks", "conditional-blocks", "waits-for"])
// Messages, gates and agent bookkeeping are not work items.
const SKIPPED_TYPES = new Set(["message", "gate", "agent", "role", "event"])

const text = (v: unknown) => (typeof v === "string" ? v : "")
/** Parse `list --json` / `ready --json` output, tolerating the shapes `bd` and `br` print. */
export function parseIssues(stdout: string): BeadsIssue[] {
  const raw: unknown = JSON.parse(stdout.trim() || "[]")
  const list = Array.isArray(raw) ? raw : ((raw as { issues?: unknown[] }).issues ?? [])
  return list.flatMap((r: Record<string, unknown>) => {
    const id = text(r.id)
    if (!id) return []
    const deps = (Array.isArray(r.dependencies) ? r.dependencies : []).flatMap((d: Record<string, unknown>) => {
      // `bd list` prints raw edges; `bd show` prints the far issue with a dependency_type.
      const on = text(d.depends_on_id) || (d.issue_id === undefined || d.issue_id === id ? text(d.id) : "")
      const type = text(d.type) || text(d.dependency_type) || "blocks"
      return on && on !== id ? [{ on, type }] : []
    })
    return [
      {
        id,
        title: text(r.title) || id,
        description: text(r.description),
        status: text(r.status) || "open",
        issueType: text(r.issue_type) || "task",
        closeReason: text(r.close_reason) || null,
        parent: text(r.parent) || deps.find((d) => d.type === "parent-child")?.on || null,
        deps
      }
    ]
  })
}

const statusOf = (issue: BeadsIssue, ready: ReadonlySet<string>): NodeStatus =>
  issue.status === "closed"
    ? "done"
    : issue.status === "in_progress" || issue.status === "hooked"
      ? "active"
      : issue.status === "deferred"
        ? "parked"
        : ready.has(issue.id)
          ? "ready"
          : "open"
const kindOf = (issue: BeadsIssue): NodeKind => (issue.issueType === "epic" ? "goal" : issue.issueType === "decision" ? "decision" : "task")

const beadsNodes = (db: Db, projectId: string) =>
  db
    .select()
    .from(nodes)
    .where(and(eq(nodes.projectId, projectId), like(nodes.externalRef, BEADS_PREFIX + "%")))
    .all()

/**
 * Mirror Beads issues into the graph. Only nodes with a `beads:` ref, and edges whose both ends are such
 * nodes, are touched: user nodes, research and every other edge stay as they are.
 */
export function applyPull(db: Db, projectId: string, issues: ReadonlyArray<BeadsIssue>, ready: ReadonlySet<string>) {
  const counts = { created: 0, updated: 0, removed: 0, edges: 0 }
  const byRef = new Map(beadsNodes(db, projectId).map((n) => [n.externalRef!, n]))
  const nodeOf = new Map<string, string>()
  const listed = issues.filter((i) => !SKIPPED_TYPES.has(i.issueType))
  for (const issue of listed) {
    const ref = BEADS_PREFIX + issue.id
    const prev = byRef.get(ref)
    const next = {
      kind: kindOf(issue),
      title: issue.title,
      summary: issue.description,
      status: statusOf(issue, ready),
      outcomeReason: issue.status === "closed" ? issue.closeReason : (prev?.outcomeReason ?? null),
      externalRef: ref
    }
    const same =
      prev &&
      prev.kind === next.kind &&
      prev.title === next.title &&
      (prev.summary ?? "") === next.summary &&
      prev.status === next.status &&
      prev.outcomeReason === next.outcomeReason
    const node = same ? prev : saveNode(db, projectId, next, prev?.id)
    if (!same) counts[prev ? "updated" : "created"]++
    nodeOf.set(issue.id, node.id)
  }
  const seen = new Set(listed.map((i) => BEADS_PREFIX + i.id))
  for (const [ref, n] of byRef)
    if (!seen.has(ref) && n.status !== "parked") {
      saveNode(db, projectId, { status: "parked", outcomeReason: "No longer in Beads" }, n.id)
      counts.removed++
    }

  const key = (from: string, to: string, relation: string) => from + " " + to + " " + relation
  const wanted = new Map<string, { fromNodeId: string; toNodeId: string; relation: "depends_on" | "parent" }>()
  for (const issue of listed) {
    const self = nodeOf.get(issue.id)!
    for (const d of issue.deps) {
      const other = nodeOf.get(d.on)
      if (!other || !BLOCKING.has(d.type)) continue
      wanted.set(key(self, other, "depends_on"), { fromNodeId: self, toNodeId: other, relation: "depends_on" })
    }
    const parent = issue.parent && nodeOf.get(issue.parent)
    if (parent) wanted.set(key(parent, self, "parent"), { fromNodeId: parent, toNodeId: self, relation: "parent" })
  }
  const mirrored = new Set(beadsNodes(db, projectId).map((n) => n.id))
  const existing = db
    .select()
    .from(edges)
    .where(and(eq(edges.projectId, projectId), inArray(edges.relation, ["depends_on", "parent"])))
    .all()
    .filter((e) => mirrored.has(e.fromNodeId) && mirrored.has(e.toNodeId))
  for (const e of existing) {
    if (wanted.delete(key(e.fromNodeId, e.toNodeId, e.relation))) continue
    db.delete(edges).where(eq(edges.id, e.id)).run()
    counts.edges++
  }
  for (const e of wanted.values()) {
    // A mirrored child has one parent: Beads' choice replaces any other parent edge.
    if (e.relation === "parent")
      db.delete(edges)
        .where(and(eq(edges.toNodeId, e.toNodeId), eq(edges.relation, "parent")))
        .run()
    try {
      addEdge(db, projectId, e)
      counts.edges++
    } catch {
      // Beads rejects cycles itself; an AgentDesk-only edge could still close one, so skip that link.
    }
  }
  return counts
}

/** Task nodes and dependency edges a Steward run wrote, found by their timestamps inside its transaction. */
export function touchedSince(db: Db, projectId: string, at: string) {
  return {
    nodeIds: db
      .select({ id: nodes.id })
      .from(nodes)
      .where(and(eq(nodes.projectId, projectId), gte(nodes.updatedAt, at)))
      .all()
      .map((n) => n.id),
    edgeIds: db
      .select({ id: edges.id })
      .from(edges)
      .where(and(eq(edges.projectId, projectId), gte(edges.createdAt, at)))
      .all()
      .map((e) => e.id)
  }
}
export type Touched = ReturnType<typeof touchedSince>

export function detect(project: Pick<Project, "beadsMode" | "repoPath">): BeadsStatus {
  const off = (reason: string): BeadsStatus => ({ mode: project.beadsMode, available: false, binary: null, reason })
  if (project.beadsMode === "off") return off("Beads is turned off for this project")
  if (!existsSync(join(project.repoPath, ".beads"))) return off("No .beads directory in the repository")
  for (const name of BINARIES) {
    const binary = findExecutable(name)
    if (binary) return { mode: project.beadsMode, available: true, binary, reason: null }
  }
  return off("Neither bd nor br is on PATH")
}

const parseCreated = (stdout: string) => {
  const out = stdout.trim()
  try {
    const raw = JSON.parse(out)
    const row = Array.isArray(raw) ? raw[0] : raw
    if (typeof row?.id === "string") return row.id as string
  } catch {
    // `--silent` style output: the bare id.
  }
  return /^[\w.-]+$/.test(out) ? out : undefined
}

const make = Effect.gen(function* () {
  const run = yield* projectStore
  const projects = yield* Projects
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

  const bd = Effect.fn("Beads.exec")(
    function* (status: BeadsStatus, cwd: string, args: string[]) {
      const res = yield* runCommand(status.binary!, args, { cwd, timeoutMs: 30_000 })
      if (res.code !== 0)
        return yield* new BadRequest({
          message: `${status.binary!.split("/").pop()} ${args[0]} failed: ${(res.stderr || res.stdout).trim().slice(0, 300)}`
        })
      return res.stdout
    },
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner)
  )
  const read = Effect.fn("Beads.read")(function* (status: BeadsStatus, cwd: string) {
    const all = parseIssues(yield* bd(status, cwd, ["list", "--all", "--limit", "0", "--json"]))
    const ready = parseIssues(yield* bd(status, cwd, ["ready", "--limit", "0", "--json"]))
    return { all, ready: new Set(ready.map((i) => i.id)) }
  })

  const status = (projectId: string) => projects.get(projectId).pipe(Effect.map(detect))

  /** Push a Steward run's task changes to Beads, so terminal agents see them in `bd ready`, then pull. */
  const exchange = Effect.fn("Beads.sync")(function* (projectId: string, touched?: Touched) {
    const project = yield* projects.get(projectId)
    const state = detect(project)
    const empty: BeadsSyncResult = { status: state, created: 0, updated: 0, removed: 0, edges: 0, pushed: 0 }
    if (!state.available) {
      if (project.beadsMode === "enabled") return yield* new BadRequest({ message: state.reason ?? "Beads is unavailable" })
      return empty
    }
    const cwd = project.repoPath
    let pushed = 0
    if (touched && (touched.nodeIds.length || touched.edgeIds.length)) {
      const before = yield* read(state, cwd)
      const known = new Map(before.all.map((i) => [i.id, i]))
      const plan = yield* run(projectId, (db) => ({
        nodes: touched.nodeIds.length ? db.select().from(nodes).where(inArray(nodes.id, touched.nodeIds)).all() : [],
        edges: touched.edgeIds.length ? db.select().from(edges).where(inArray(edges.id, touched.edgeIds)).all() : [],
        parents: db
          .select()
          .from(edges)
          .where(and(eq(edges.projectId, projectId), eq(edges.relation, "parent")))
          .all(),
        refs: new Map(beadsNodes(db, projectId).map((n) => [n.id, n.externalRef!.slice(BEADS_PREFIX.length)]))
      }))
      const finished = new Set(["done", "merged", "dead_end"])
      for (const n of plan.nodes) {
        if (n.kind !== "task" || n.externalRef || finished.has(n.status) || n.status === "parked") continue
        const parent = plan.parents.find((e) => e.toNodeId === n.id)
        const parentRef = parent && plan.refs.get(parent.fromNodeId)
        const args = ["create", n.title, "--type", "task", "--json"]
        if (n.summary) args.push("--description", n.summary)
        if (parentRef) args.push("--parent", parentRef)
        const id = parseCreated(yield* bd(state, cwd, args))
        if (!id) return yield* new BadRequest({ message: "Beads did not report the new issue id" })
        yield* run(
          projectId,
          (db) =>
            db
              .update(nodes)
              .set({ externalRef: BEADS_PREFIX + id })
              .where(eq(nodes.id, n.id))
              .run(),
          ["graph"]
        )
        plan.refs.set(n.id, id)
        pushed++
      }
      for (const n of plan.nodes) {
        const id = plan.refs.get(n.id)
        const issue = id ? known.get(id) : undefined
        if (!id || !finished.has(n.status) || issue?.status === "closed") continue
        yield* bd(state, cwd, ["close", id, "--reason", n.outcomeReason || "Completed (verified by AgentDesk)"])
        pushed++
      }
      for (const e of plan.edges) {
        const from = plan.refs.get(e.fromNodeId)
        const to = plan.refs.get(e.toNodeId)
        if (e.relation !== "depends_on" || !from || !to) continue
        if (known.get(from)?.deps.some((d) => d.on === to && BLOCKING.has(d.type))) continue
        yield* bd(state, cwd, ["dep", "add", from, to])
        pushed++
      }
    }
    const { all, ready } = yield* read(state, cwd)
    const counts = yield* run(
      projectId,
      (db) => {
        const counts = applyPull(db, projectId, all, ready)
        const changed = counts.created + counts.updated + counts.removed + counts.edges + pushed
        if (changed)
          append(db, projectId, {
            actor: "steward",
            kind: "tasks_synced",
            title: "Synced tasks with Beads",
            detail: [
              pushed && pushed + " pushed",
              counts.created && counts.created + " new",
              counts.updated && counts.updated + " updated",
              counts.removed && counts.removed + " gone",
              counts.edges && counts.edges + " links"
            ]
              .filter(Boolean)
              .join(" · ")
          })
        return counts
      },
      ["graph", "timeline"]
    )
    return { status: state, ...counts, pushed } satisfies BeadsSyncResult
  })
  return {
    status,
    sync: (projectId: string) => exchange(projectId),
    push: (projectId: string, touched: Touched) => exchange(projectId, touched)
  }
})
export class Beads extends Context.Service<Beads, Effect.Success<typeof make>>()("agentdesk/Beads") {
  static layer = Layer.effect(Beads, make)
}
