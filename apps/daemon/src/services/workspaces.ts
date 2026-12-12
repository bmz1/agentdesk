import { existsSync, mkdirSync, realpathSync } from "node:fs"
import { join } from "node:path"
import type { Diff, Project, Workspace } from "@agentdesk/contracts"
import { projects, workspaces } from "@agentdesk/db"
import * as Git from "@agentdesk/git"
import { runCommand } from "@agentdesk/harness-core"
import { and, desc, eq, isNull, or } from "drizzle-orm"
import { Context, Duration, Effect, Layer } from "effect"
import { ChildProcessSpawner } from "effect/process"
import { DaemonConfig } from "../config"
import { BadRequest, Conflict, type DbError, NotFound } from "../errors"
import { newId, nowIso, shortId } from "../util"
import { Database } from "./database"

/** Per-worktree AgentDesk context directory (compiled context.md); git-excluded. */
export const AGENT_DIR = ".agentdesk"

type Row = typeof workspaces.$inferSelect
const toWorkspace = (r: Row): Workspace => ({
  id: r.id,
  projectId: r.projectId,
  nodeId: r.nodeId,
  branch: r.branch,
  path: r.path,
  baseCommit: r.baseCommit,
  cleanupState: r.cleanupState as Workspace["cleanupState"],
  setupState: r.setupState === "pending" ? "pending" : "done",
  createdAt: r.createdAt
})

export interface AllocateInput {
  readonly project: Project
  readonly nodeId?: string
  readonly slug: string
  /** Optional explicit base commit/ref (e.g. when forking a sibling POC variant from the same base). */
  readonly baseRef?: string
}

export const canonicalPath = (p: string) => {
  try {
    return realpathSync(p)
  } catch {
    return p.replace(/\/+$/, "")
  }
}

export const pendingSetup = (workspace: Workspace, project: Project): string | undefined =>
  workspace.setupState === "pending" ? project.setupCommand?.trim() || undefined : undefined

export interface SetupResult {
  readonly ok: boolean
  readonly exitCode: number | null
  readonly output: string
  readonly durationMs: number
}

export const SETUP_TIMEOUT_MS = 20 * 60_000
const SETUP_OUTPUT_CHARS = 8_000
const tail = (s: string) => (s.length > SETUP_OUTPUT_CHARS ? `…${s.slice(-SETUP_OUTPUT_CHARS)}` : s)

export interface WorkspacesShape {
  /** Create a dedicated git worktree + branch for a project node or variant. */
  readonly allocate: (input: AllocateInput) => Effect.Effect<Workspace, Git.GitError | BadRequest | DbError>
  /** Reuse the node's most recent active workspace, or allocate a new one. */
  readonly forNode: (input: AllocateInput & { readonly nodeId: string }) => Effect.Effect<Workspace, Git.GitError | BadRequest | DbError>
  readonly listForProject: (projectId: string) => Effect.Effect<ReadonlyArray<Workspace>, DbError>
  readonly runSetup: (workspace: Workspace, project: Project, command: string) => Effect.Effect<SetupResult, DbError>
  readonly get: (id: string) => Effect.Effect<Workspace, NotFound | DbError>
  readonly latestForNode: (nodeId: string) => Effect.Effect<Workspace | undefined, DbError>
  readonly lock: (id: string, holder: string) => Effect.Effect<void, Conflict | DbError>
  readonly unlock: (id: string, holder: string) => Effect.Effect<void, DbError>
  readonly diff: (id: string) => Effect.Effect<Diff, NotFound | Git.GitError | DbError>
  readonly cleanup: (id: string, force?: boolean) => Effect.Effect<Workspace, NotFound | Conflict | Git.GitError | DbError>
}

export class Workspaces extends Context.Service<Workspaces, WorkspacesShape>()("agentdesk/Workspaces") {}

export const WorkspacesLive = Layer.effect(
  Workspaces,
  Effect.gen(function* () {
    const config = yield* DaemonConfig
    const { use } = yield* Database
    const withProcesses = Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, yield* ChildProcessSpawner.ChildProcessSpawner)
    const projectRepo = (projectId: string) =>
      use((db) => db.select({ repoPath: projects.repoPath }).from(projects).where(eq(projects.id, projectId)).get()?.repoPath)

    const get = (id: string) =>
      use((db) => db.select().from(workspaces).where(eq(workspaces.id, id)).get()).pipe(
        Effect.flatMap((r) => (r ? Effect.succeed(toWorkspace(r)) : Effect.fail(new NotFound({ entity: "workspace", id }))))
      )

    const allocate = Effect.fn("Workspaces.allocate")(function* (input: AllocateInput) {
      const { project } = input
      yield* Effect.annotateCurrentSpan({ nodeId: input.nodeId ?? "", projectId: project.id })
      if (!(yield* Git.isRepository(project.repoPath))) {
        return yield* new BadRequest({ message: `Project repository is missing: ${project.repoPath}` })
      }
      const id = newId()
      const sid = shortId(id)
      const slug = Git.slugify(input.slug, 36) || "work"
      const branch = `agentdesk/${project.key.toLowerCase()}-${slug}-${sid}`
      const dir = join(config.worktreesDir, project.key.toLowerCase())
      mkdirSync(dir, { recursive: true })
      const path = join(dir, `${slug}-${sid}`)
      const baseRef = input.baseRef ?? project.defaultBranch
      const base = yield* Git.revParse(project.repoPath, baseRef).pipe(Effect.catch(() => Git.revParse(project.repoPath, "HEAD")))
      yield* Git.worktreeAdd(project.repoPath, path, branch, base)
      yield* Git.ensureExcluded(path, `/${AGENT_DIR}/`)
      const row: Row = {
        id,
        projectId: project.id,
        nodeId: input.nodeId ?? null,
        branch,
        path,
        baseCommit: base,
        cleanupState: "active",
        setupState: project.setupCommand?.trim() ? "pending" : "done",
        lockedBy: null,
        createdAt: yield* nowIso
      }
      yield* use((db) => db.insert(workspaces).values(row).run())
      yield* Effect.annotateCurrentSpan({ branch, workspaceId: id })
      return toWorkspace(row)
    }, withProcesses)

    const runSetup = Effect.fn("Workspaces.runSetup")(function* (ws: Workspace, project: Project, command: string) {
      yield* Effect.annotateCurrentSpan({ workspaceId: ws.id, command })
      const [elapsed, r] = yield* runCommand("sh", ["-c", command], {
        cwd: ws.path,
        timeoutMs: SETUP_TIMEOUT_MS,
        env: {
          AGENTDESK_WORKSPACE_PATH: ws.path,
          AGENTDESK_ROOT_PATH: project.repoPath,
          AGENTDESK_BRANCH: ws.branch,
          FORCE_COLOR: "0"
        }
      }).pipe(withProcesses, Effect.timed)
      const result: SetupResult = {
        ok: r.code === 0,
        exitCode: r.code,
        output: tail([r.stdout.trimEnd(), r.stderr.trimEnd()].filter(Boolean).join("\n")),
        durationMs: Duration.toMillis(elapsed)
      }
      yield* Effect.annotateCurrentSpan({ exitCode: r.code ?? -1, durationMs: result.durationMs })
      if (result.ok) yield* use((db) => db.update(workspaces).set({ setupState: "done" }).where(eq(workspaces.id, ws.id)).run())
      return result
    })

    const latestRow = (nodeId: string) =>
      use((db) =>
        db
          .select()
          .from(workspaces)
          .where(and(eq(workspaces.nodeId, nodeId), eq(workspaces.cleanupState, "active")))
          .orderBy(desc(workspaces.createdAt))
          .limit(1)
          .get()
      )

    const forNode = Effect.fn("Workspaces.forNode")(function* (input: AllocateInput & { readonly nodeId: string }) {
      const existing = yield* latestRow(input.nodeId)
      const ws = existing && !existing.lockedBy && existsSync(existing.path) ? toWorkspace(existing) : yield* allocate(input)
      yield* withProcesses(Git.ensureExcluded(ws.path, `/${AGENT_DIR}/`))
      return ws
    })

    const lock = (id: string, holder: string) =>
      use(
        (db) =>
          db
            .update(workspaces)
            .set({ lockedBy: holder })
            .where(and(eq(workspaces.id, id), or(isNull(workspaces.lockedBy), eq(workspaces.lockedBy, holder))))
            .run().changes
      ).pipe(
        Effect.flatMap((changes) =>
          changes === 1 ? Effect.void : Effect.fail(new Conflict({ message: "Workspace already has an active writer" }))
        )
      )

    const unlock = (id: string, holder: string) =>
      use((db) =>
        db
          .update(workspaces)
          .set({ lockedBy: null })
          .where(and(eq(workspaces.id, id), eq(workspaces.lockedBy, holder)))
          .run()
      ).pipe(Effect.asVoid)

    const diff = Effect.fn("Workspaces.diff")(function* (id: string) {
      yield* Effect.annotateCurrentSpan({ workspaceId: id })
      const ws = yield* get(id)
      if (!existsSync(ws.path)) {
        const repo = yield* projectRepo(ws.projectId)
        if (!repo) return yield* new NotFound({ entity: "worktree", id })
        return yield* Git.git(repo, ["diff", "--no-color", `${ws.baseCommit}...${ws.branch}`]).pipe(
          Effect.map((patch): Diff => ({ branch: ws.branch, baseCommit: ws.baseCommit, headCommit: null, files: [], patch, commits: [] }))
        )
      }
      return yield* Git.diffAgainst(ws.path, ws.baseCommit)
    }, withProcesses)

    const cleanup = Effect.fn("Workspaces.cleanup")(function* (id: string, force = false) {
      yield* Effect.annotateCurrentSpan({ workspaceId: id, force })
      const ws = yield* get(id)
      if (ws.cleanupState === "removed") return ws
      const row = yield* use((db) => db.select().from(workspaces).where(eq(workspaces.id, id)).get())
      if (row?.lockedBy) return yield* new Conflict({ message: "Workspace is in use" })
      if (existsSync(ws.path)) {
        if (!force && !(yield* Git.isClean(ws.path))) {
          return yield* new Conflict({ message: "Worktree has uncommitted changes; commit them or force cleanup" })
        }
        const repo = yield* projectRepo(ws.projectId)
        if (repo) yield* Git.worktreeRemove(repo, ws.path, force)
      }
      yield* use((db) => db.update(workspaces).set({ cleanupState: "removed" }).where(eq(workspaces.id, id)).run())
      return { ...ws, cleanupState: "removed" as const }
    }, withProcesses)

    return Workspaces.of({
      allocate,
      forNode,
      listForProject: (projectId) =>
        use((db) =>
          db.select().from(workspaces).where(eq(workspaces.projectId, projectId)).orderBy(desc(workspaces.createdAt)).all().map(toWorkspace)
        ),
      runSetup,
      get,
      latestForNode: (nodeId) => latestRow(nodeId).pipe(Effect.map((r) => (r ? toWorkspace(r) : undefined))),
      lock,
      unlock,
      diff,
      cleanup
    })
  })
)
