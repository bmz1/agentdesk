import type {
  Comparison,
  DecideNodeBody,
  NodeStatus,
  ForkNodeBody,
  HarnessId,
  LaunchPlan,
  ProjectNode,
  StewardPatch,
  VariantFacts
} from "@agentdesk/contracts"
import { type Db, comparisons, nodeEdges as edges, projectNodes as nodes, stewardRuns, workspaces } from "@agentdesk/db"
import * as Git from "@agentdesk/git"
import { and, desc, eq, isNotNull } from "drizzle-orm"
import { Context, Effect, Layer } from "effect"
import { ChildProcessSpawner } from "effect/process"
import { BadRequest, NotFound } from "../errors"
import { newId } from "../util"
import { ContextCompiler } from "./context-compiler"
import { addEdge, saveNode } from "./graph"
import { findNode } from "./memory"
import { Projects } from "./projects"
import { projectStore } from "./project-store"
import { append } from "./timeline"
import { Workspaces } from "./workspaces"

export const compareInstructions = `Compare the variants in variants. Each lists its branch, changed files, line counts, overlapping files, test status, findings and a diff excerpt. Read the worktrees if needed.
Return comparison {summary, criteria:[{name, cells:[{nodeId, assessment}]}], recommendation} with one cell per variant for each criterion. Cover approach, scope of change, risk, test evidence and open questions. Assessments are short and factual. recommendation names a variant and why, or null if the evidence is not enough.
You may return upsertResearch for durable findings. Do not return upsertNodes, addEdges or briefOps.`

export const decomposeInstructions = `Break the target node into dependency-linked child tasks or explorations. Return upsertNodes for new nodes only, each with a unique "new:name" id, kind task or exploration, a title and a summary. parentId defaults to the target; set it to another "new:" id for deeper levels. Return addEdges with relation depends_on (fromNodeId depends on toNodeId) among new nodes, or from a new node to an existing node. Do not change existing nodes.`

export const requireNodeRef = (db: Db, projectId: string, ref: string) => {
  const node = findNode(db, projectId, ref)
  if (!node) throw new NotFound({ entity: "node", id: ref })
  return node
}
const activeWorkspace = (db: Db, nodeId: string) =>
  db
    .select()
    .from(workspaces)
    .where(and(eq(workspaces.nodeId, nodeId), eq(workspaces.cleanupState, "active")))
    .orderBy(desc(workspaces.createdAt))
    .get()

const binaries: Record<HarnessId, string> = { claude: "claude", codex: "codex", opencode: "opencode", antigravity: "agy", mock: "true" }

/** Facts that need no model: changed files, line counts, overlap and the latest test result per variant. */
export const variantFacts = Effect.fn("Variants.facts")(function* (db: Db, projectId: string, ids: ReadonlyArray<string>) {
  const rows = ids.map((id) => requireNodeRef(db, projectId, id))
  const facts = yield* Effect.forEach(rows, (n) =>
    Effect.gen(function* () {
      const ws = activeWorkspace(db, n.id)
      const diff = ws ? yield* Git.diffAgainst(ws.path, ws.baseCommit).pipe(Effect.orElseSucceed(() => undefined)) : undefined
      const test = db
        .select({ status: stewardRuns.testStatus })
        .from(stewardRuns)
        .where(and(eq(stewardRuns.nodeId, n.id), isNotNull(stewardRuns.testStatus)))
        .orderBy(desc(stewardRuns.startedAt))
        .get()
      return {
        fact: {
          nodeId: n.id,
          title: n.title,
          status: n.status,
          branch: ws?.branch ?? n.branch,
          files: diff?.files.map((f) => f.path) ?? [],
          additions: diff?.files.reduce((s, f) => s + f.additions, 0) ?? 0,
          deletions: diff?.files.reduce((s, f) => s + f.deletions, 0) ?? 0,
          overlap: [] as string[],
          testStatus: test?.status ?? null
        } satisfies VariantFacts,
        patch: diff?.patch.slice(0, 3000) ?? ""
      }
    })
  )
  for (const f of facts) f.fact.overlap = f.fact.files.filter((path) => facts.some((o) => o !== f && o.fact.files.includes(path)))
  return { nodes: rows, facts }
})

export function saveComparison(
  db: Db,
  projectId: string,
  facts: ReadonlyArray<VariantFacts>,
  c: NonNullable<StewardPatch["comparison"]>,
  stewardRunId: string,
  at: string
) {
  const ids = new Set(facts.map((f) => f.nodeId))
  for (const row of c.criteria)
    for (const cell of row.cells) if (!ids.has(cell.nodeId)) throw new BadRequest({ message: "Comparison names an unknown variant" })
  const row = db
    .insert(comparisons)
    .values({
      id: newId(),
      projectId,
      nodeIds: [...ids],
      facts: [...facts],
      summary: c.summary,
      criteria: c.criteria.map((r) => ({ name: r.name, cells: [...r.cells] })),
      recommendation: c.recommendation ?? null,
      stewardRunId,
      createdAt: at
    })
    .returning()
    .get()
  append(db, projectId, {
    actor: "steward",
    kind: "variants_compared",
    title: "Compared " + facts.map((f) => f.title).join(" vs "),
    detail: c.summary + (c.recommendation ? "\nRecommendation: " + c.recommendation : "")
  })
  return row as Comparison
}

/** Add only new children under the target. Existing nodes and their dependencies stay untouched. */
export function applyDecompose(db: Db, projectId: string, targetId: string, patch: StewardPatch) {
  const target = requireNodeRef(db, projectId, targetId)
  const proposed = patch.upsertNodes ?? []
  if (!proposed.length) throw new BadRequest({ message: "Decomposition returned no nodes" })
  const aliases = new Map<string, string>()
  for (const n of proposed) {
    if (!n.id?.startsWith("new:") || aliases.has(n.id))
      throw new BadRequest({ message: "Decomposition may only add uniquely named new nodes" })
    if (!["task", "exploration"].includes(n.kind)) throw new BadRequest({ message: "Decomposition adds tasks or explorations" })
    aliases.set(n.id, saveNode(db, projectId, { kind: n.kind, title: n.title, summary: n.summary, status: "open" }).id)
  }
  const resolve = (ref: string) => aliases.get(ref) ?? (ref.startsWith("new:") ? undefined : requireNodeRef(db, projectId, ref).id)
  let count = proposed.length
  for (const n of proposed) {
    const parent = n.parentId ? resolve(n.parentId) : target.id
    if (!parent || (n.parentId && !n.parentId.startsWith("new:") && parent !== target.id))
      throw new BadRequest({ message: "New nodes must sit under the target or another new node" })
    addEdge(db, projectId, { fromNodeId: parent, toNodeId: aliases.get(n.id!)!, relation: "parent" })
    count++
  }
  for (const e of patch.addEdges ?? []) {
    const from = aliases.get(e.fromNodeId)
    const to = resolve(e.toNodeId)
    if (e.relation !== "depends_on" || !from || !to)
      throw new BadRequest({ message: "Decomposition edges must be depends_on from a new node" })
    addEdge(db, projectId, { fromNodeId: from, toNodeId: to, relation: "depends_on" })
    count++
  }
  append(db, projectId, {
    actor: "steward",
    kind: "task_updated",
    nodeId: target.id,
    title: "Decomposed " + target.title,
    detail: proposed.map((n) => "- " + n.title).join("\n")
  })
  return count
}

const make = Effect.gen(function* () {
  const run = yield* projectStore
  const projects = yield* Projects
  const ws = yield* Workspaces
  const compiler = yield* ContextCompiler
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

  const fork = Effect.fn("Variants.fork")(function* (projectId: string, ref: string, body: ForkNodeBody) {
    const project = yield* projects.get(projectId)
    const { variant, baseRef } = yield* run(
      projectId,
      (db) => {
        const source = requireNodeRef(db, projectId, ref)
        const parent =
          source.kind === "goal"
            ? source.id
            : db
                .select()
                .from(edges)
                .where(and(eq(edges.toNodeId, source.id), eq(edges.relation, "parent")))
                .get()?.fromNodeId
        const variant = saveNode(db, projectId, {
          kind: "variant",
          title: body.title,
          summary: body.summary ?? "",
          status: "active",
          harness: body.harness ?? null,
          parentId: parent ?? null
        })
        addEdge(db, projectId, { fromNodeId: variant.id, toNodeId: source.id, relation: "forked_from" })
        append(db, projectId, {
          actor: "user",
          kind: "variant_forked",
          nodeId: variant.id,
          title: "Forked " + body.title + " from " + source.title,
          detail: body.summary ?? ""
        })
        const baseRef = body.from ?? activeWorkspace(db, source.id)?.baseCommit ?? source.baseCommit ?? undefined
        return { variant, baseRef }
      },
      ["graph", "timeline"]
    )
    const workspace = yield* ws.allocate({ project, nodeId: variant.id, slug: body.title, baseRef })
    const node = yield* run(
      projectId,
      (db) =>
        db
          .update(nodes)
          .set({ workspaceId: workspace.id, branch: workspace.branch, baseCommit: workspace.baseCommit })
          .where(eq(nodes.id, variant.id))
          .returning()
          .get() as ProjectNode,
      ["graph"]
    )
    yield* compiler.refresh(projectId)
    return { node, workspace }
  })

  const decide = (projectId: string, ref: string, b: DecideNodeBody) =>
    run(
      projectId,
      (db) => {
        const node = requireNodeRef(db, projectId, ref)
        const reason = b.reason?.trim()
        if (b.outcome !== "winner" && !reason) throw new BadRequest({ message: "Give a reason for parking or rejecting a variant" })
        const status: NodeStatus =
          b.outcome === "park"
            ? "parked"
            : b.outcome === "dead_end"
              ? "dead_end"
              : ["parked", "dead_end"].includes(node.status)
                ? "active"
                : (node.status as NodeStatus)
        const saved = saveNode(
          db,
          projectId,
          { status, outcomeReason: reason || (b.outcome === "winner" ? "Chosen variant" : null) },
          node.id
        )
        append(db, projectId, {
          actor: "user",
          kind: "variant_decided",
          nodeId: node.id,
          title: (b.outcome === "winner" ? "Chose " : b.outcome === "park" ? "Parked " : "Rejected ") + node.title,
          detail: reason ?? ""
        })
        return saved
      },
      ["graph", "timeline"]
    )

  const launch = Effect.fn("Variants.launch")(function* (projectId: string, ref: string, harness?: HarnessId) {
    const project = yield* projects.get(projectId)
    const node = yield* run(projectId, (db) => requireNodeRef(db, projectId, ref))
    const workspace = yield* ws.forNode({ project, nodeId: node.id, slug: node.title })
    const setupCommand = workspace.setupState === "pending" ? project.setupCommand?.trim() : undefined
    const setup = setupCommand ? yield* ws.runSetup(workspace, project, setupCommand) : undefined
    if (setup && !setup.ok) return yield* new BadRequest({ message: "Worktree setup failed:\n" + setup.output.slice(-2000) })
    yield* run(
      projectId,
      (db) => db.update(nodes).set({ workspaceId: workspace.id, branch: workspace.branch }).where(eq(nodes.id, node.id)).run(),
      ["graph"]
    )
    yield* compiler.refresh(projectId)
    const chosen = harness ?? (node.harness as HarnessId | null) ?? project.defaultHarness
    return {
      nodeId: node.id,
      workspaceId: workspace.id,
      cwd: workspace.path,
      harness: chosen,
      command: [binaries[chosen]],
      env: { AGENTDESK_PROJECT: projectId, AGENTDESK_NODE: node.id },
      setup: setup && { ok: setup.ok, output: setup.output }
    } satisfies LaunchPlan
  })

  return {
    fork,
    decide,
    launch,
    facts: (projectId: string, ids: ReadonlyArray<string>) =>
      run(projectId, (db) => db).pipe(
        Effect.flatMap((db) => variantFacts(db, projectId, ids)),
        Effect.map((r) => r.facts.map((f) => f.fact)),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner)
      ),
    comparisons: (projectId: string) =>
      run(projectId, (db) =>
        db.select().from(comparisons).where(eq(comparisons.projectId, projectId)).orderBy(desc(comparisons.createdAt)).all()
      ).pipe(Effect.map((rows) => rows as Comparison[]))
  }
})
export class Variants extends Context.Service<Variants, Effect.Success<typeof make>>()("agentdesk/Variants") {
  static layer = Layer.effect(Variants, make)
}
