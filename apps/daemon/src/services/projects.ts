import { existsSync, realpathSync } from "node:fs"
import { resolve } from "node:path"
import { recordIntake } from "./assembly"
import { replaceBrief } from "./brief"
import type { CreateProjectBody, Project, ProjectIntake, UpdateProjectBody } from "@agentdesk/contracts"
import { projects, workspaces } from "@agentdesk/db"
import * as Git from "@agentdesk/git"
import { asc, eq } from "drizzle-orm"
import { Context, Effect, Layer } from "effect"
import { ChildProcessSpawner } from "effect/process"
import { BadRequest, Conflict, type DbError, NotFound } from "../errors"
import { newId, nowIso } from "../util"
import { Database } from "./database"
import { HarnessSettings } from "./harness-settings"
import { Notices } from "./notices"

type ProjectRow = typeof projects.$inferSelect

const canonicalPath = (p: string) => {
  try {
    return realpathSync(p)
  } catch {
    return resolve(p).replace(/\/+$/, "")
  }
}

export const toProject = (r: ProjectRow): Project => ({
  id: r.id,
  key: r.key,
  name: r.name,
  repoPath: r.repoPath,
  defaultBranch: r.defaultBranch,
  gitProvider: r.gitProvider as Project["gitProvider"],
  defaultHarness: r.defaultHarness as Project["defaultHarness"],
  stewardHarness: (r.stewardHarness as Project["stewardHarness"]) ?? null,
  stewardModel: r.stewardModel,
  beadsMode: r.beadsMode as Project["beadsMode"],
  testCommand: r.testCommand,
  setupCommand: r.setupCommand,
  brief: r.brief,
  status: r.status as Project["status"],
  createdAt: r.createdAt,
  updatedAt: r.updatedAt
})

export interface ProjectsShape {
  readonly list: Effect.Effect<ReadonlyArray<Project>, DbError>
  readonly get: (id: string) => Effect.Effect<Project, NotFound | DbError>
  /** Locate the registered project matching a repo directory or one of its worktrees. */
  readonly forCwd: (cwd: string) => Effect.Effect<Project | undefined, DbError>
  readonly register: (
    body: CreateProjectBody
  ) => Effect.Effect<{ project: Project; intake?: ProjectIntake }, BadRequest | Conflict | DbError>
  readonly create: (body: Omit<CreateProjectBody, "initialContext">) => Effect.Effect<Project, BadRequest | Conflict | DbError>
  readonly update: (id: string, body: UpdateProjectBody) => Effect.Effect<Project, NotFound | BadRequest | DbError>
  readonly remove: (id: string) => Effect.Effect<void, NotFound | DbError>
}

export class Projects extends Context.Service<Projects, ProjectsShape>()("agentdesk/Projects") {}

export const deriveKey = (name: string) => {
  const words = name
    .toUpperCase()
    .replace(/[^A-Z0-9 ]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
  const key = words.length > 1 ? words.map((w) => w[0]).join("") : (words[0] ?? "PRJ").slice(0, 4)
  return key.slice(0, 6) || "PRJ"
}

export const ProjectsLive = Layer.effect(
  Projects,
  Effect.gen(function* () {
    const { use, tx } = yield* Database
    const notices = yield* Notices
    const defaults = yield* HarnessSettings
    const withProcesses = Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, yield* ChildProcessSpawner.ChildProcessSpawner)

    const get = (id: string) =>
      use((db) => db.select().from(projects).where(eq(projects.id, id)).get()).pipe(
        Effect.flatMap((r) => (r ? Effect.succeed(toProject(r)) : Effect.fail(new NotFound({ entity: "project", id }))))
      )

    const validateRepo = (repoPath: string) =>
      withProcesses(
        Effect.gen(function* () {
          const path = resolve(repoPath.replace(/^~(?=\/|$)/, process.env.HOME ?? "~"))
          if (!existsSync(path)) return yield* new BadRequest({ message: `Path does not exist: ${path}` })
          if (!(yield* Git.isRepository(path))) return yield* new BadRequest({ message: `Not a git repository: ${path}` })
          return yield* Git.repoRoot(path).pipe(Effect.orElseSucceed(() => path))
        })
      ).pipe(Effect.withSpan("Projects.validateRepo", { attributes: { repoPath } }))

    const forCwd = Effect.fn("Projects.forCwd")(function* (cwd: string) {
      const target = canonicalPath(cwd)
      const allProjects = yield* use((db) => db.select().from(projects).all())
      const match = (root: string) => {
        const canon = canonicalPath(root)
        return target === canon || target.startsWith(`${canon}/`)
      }
      const direct = allProjects.filter((p) => match(p.repoPath)).sort((a, b) => b.repoPath.length - a.repoPath.length)[0]
      if (direct) return toProject(direct)
      const allWorkspaces = yield* use((db) => db.select().from(workspaces).all())
      const ws = allWorkspaces.find((w) => w.cleanupState !== "removed" && match(w.path))
      if (ws) {
        const owner = allProjects.find((p) => p.id === ws.projectId)
        if (owner) return toProject(owner)
      }
      // Linked worktrees created outside AgentDesk share the main repository's git directory.
      if (existsSync(target)) {
        const common = yield* withProcesses(Git.git(target, ["rev-parse", "--path-format=absolute", "--git-common-dir"])).pipe(
          Effect.orElseSucceed(() => "")
        )
        const owner = common && allProjects.find((p) => canonicalPath(p.repoPath + "/.git") === canonicalPath(common.trim()))
        if (owner) return toProject(owner)
      }
      return undefined
    })

    const register = Effect.fn("Projects.register")(function* (body: CreateProjectBody) {
      if (body.initialContext !== undefined && !body.initialContext.trim())
        return yield* new BadRequest({ message: "Enter project context" })
      const configured = yield* defaults.get
      const repoPath = yield* validateRepo(body.repoPath)
      const key = (body.key?.trim() || deriveKey(body.name)).toUpperCase().replace(/[^A-Z0-9]/g, "")
      if (!key) return yield* new BadRequest({ message: "Project key must contain letters or digits" })
      const existing = yield* use((db) => db.select().from(projects).where(eq(projects.key, key)).get())
      if (existing) return yield* new Conflict({ message: `Project key ${key} is already used` })
      const defaultBranch = body.defaultBranch || (yield* withProcesses(Git.defaultBranch(repoPath)))
      const gitProvider = body.gitProvider ?? Git.detectProvider(yield* withProcesses(Git.remoteUrl(repoPath)))
      const now = yield* nowIso
      const row: ProjectRow = {
        id: newId(),
        key,
        name: body.name,
        repoPath,
        defaultBranch,
        gitProvider,
        defaultHarness: body.defaultHarness ?? configured.defaultHarness,
        stewardHarness: body.stewardHarness ?? null,
        stewardModel: body.stewardModel?.trim() || null,
        beadsMode: body.beadsMode ?? "auto",
        testCommand: body.testCommand ?? null,
        setupCommand: body.setupCommand?.trim() || null,
        brief: "",
        status: "active",
        createdAt: now,
        updatedAt: now
      }
      const intake = yield* tx((db) => {
        db.insert(projects).values(row).run()
        if (body.brief?.trim()) row.brief = replaceBrief(db, row.id, body.brief, now)
        return body.initialContext ? recordIntake(db, row.id, body.initialContext) : undefined
      })
      yield* notices.publish({ topic: "projects", projectId: row.id })
      yield* Effect.annotateCurrentSpan({ projectId: row.id, key })
      return { project: toProject(row), intake }
    })

    const update = Effect.fn("Projects.update")(function* (id: string, body: UpdateProjectBody) {
      yield* get(id)
      const updatedAt = yield* nowIso
      const repoPath = body.repoPath ? yield* validateRepo(body.repoPath) : undefined
      yield* tx((db) => {
        db.update(projects)
          .set({
            ...(body.name !== undefined && { name: body.name }),
            ...(repoPath !== undefined && { repoPath }),
            ...(body.defaultBranch !== undefined && { defaultBranch: body.defaultBranch }),
            ...(body.gitProvider !== undefined && { gitProvider: body.gitProvider }),
            ...(body.defaultHarness !== undefined && { defaultHarness: body.defaultHarness }),
            ...(body.stewardHarness !== undefined && { stewardHarness: body.stewardHarness }),
            ...(body.stewardModel !== undefined && { stewardModel: body.stewardModel?.trim() || null }),
            ...(body.beadsMode !== undefined && { beadsMode: body.beadsMode }),
            ...(body.testCommand !== undefined && { testCommand: body.testCommand }),
            ...(body.setupCommand !== undefined && { setupCommand: body.setupCommand?.trim() || null }),
            ...(body.status !== undefined && { status: body.status }),
            updatedAt
          })
          .where(eq(projects.id, id))
          .run()
        // The brief is itemized: a text edit becomes item-level adds and removes.
        if (body.brief !== undefined) replaceBrief(db, id, body.brief, updatedAt)
      })
      yield* notices.publish({ topic: "projects", projectId: id })
      if (body.brief !== undefined) yield* notices.publish({ topic: "brief", projectId: id })
      return yield* get(id)
    })

    const remove = Effect.fn("Projects.remove")(function* (id: string) {
      yield* get(id)
      yield* use((db) => db.delete(projects).where(eq(projects.id, id)).run())
      yield* notices.publish({ topic: "projects", projectId: id })
    })

    return Projects.of({
      list: use((db) => db.select().from(projects).orderBy(asc(projects.name)).all().map(toProject)),
      get,
      forCwd,
      register,
      create: (body) => register(body).pipe(Effect.map((result) => result.project)),
      update,
      remove
    })
  })
)
