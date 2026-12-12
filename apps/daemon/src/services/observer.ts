import { existsSync } from "node:fs"
import { join } from "node:path"
import type { HookIngestBody } from "@agentdesk/contracts"
import { observedSessions as sessions, workspaces, projectNodes } from "@agentdesk/db"
import * as Git from "@agentdesk/git"
import { and, desc, eq, isNull } from "drizzle-orm"
import { Context, Effect, Layer, Schedule } from "effect"
import { ChildProcessSpawner } from "effect/process"
import { BadRequest, NotFound } from "../errors"
import { newId } from "../util"
import { ContextCompiler } from "./context-compiler"
import { Projects } from "./projects"
import { Steward } from "./steward"
import { projectStore, requireNode } from "./project-store"
import { append } from "./timeline"
import { canonicalPath } from "./workspaces"

const make = Effect.gen(function* () {
  const scope = yield* Effect.scope
  const run = yield* projectStore
  const projects = yield* Projects
  const compiler = yield* ContextCompiler
  const steward = yield* Steward
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const ingest = Effect.fn("Observer.ingest")(function* (b: HookIngestBody) {
    const p = yield* projects.forCwd(b.cwd)
    if (!p || (b.projectId && b.projectId !== p.id)) return { accepted: false }
    const projectId = p.id
    const externalSessionId = b.externalSessionId || b.harness + ":" + canonicalPath(b.cwd)
    const session =
      b.event === "git_commit"
        ? undefined
        : yield* run(
            projectId,
            (db) => {
              const old = db
                .select()
                .from(sessions)
                .where(and(eq(sessions.harness, b.harness), eq(sessions.externalSessionId, externalSessionId)))
                .get()
              if (old && old.projectId !== projectId) throw new BadRequest({ message: "Session belongs to another project" })
              const cwd = canonicalPath(b.cwd)
              const workspace = db
                .select()
                .from(workspaces)
                .where(eq(workspaces.projectId, projectId))
                .all()
                .find((w) => w.cleanupState !== "removed" && (cwd === canonicalPath(w.path) || cwd.startsWith(canonicalPath(w.path) + "/")))
              const nodeId = b.nodeId ?? old?.nodeId ?? workspace?.nodeId ?? null
              if (nodeId !== null) requireNode(db, projectId, nodeId)
              const now = new Date().toISOString()
              const data = {
                cwd,
                nodeId,
                branch: b.branch ?? old?.branch ?? workspace?.branch,
                transcriptPath: b.transcriptPath ?? old?.transcriptPath,
                lastActivityAt: now,
                lastHookEvent: b.event,
                state: b.event === "session_end" ? "ended" : b.event === "stop" ? "idle" : "active"
              }
              if (old)
                return db
                  .update(sessions)
                  .set({ ...data, lastDigestCursor: old.transcriptPath !== data.transcriptPath ? 0 : old.lastDigestCursor })
                  .where(eq(sessions.id, old.id))
                  .returning()
                  .get()
              append(db, projectId, {
                kind: "session_started",
                nodeId,
                harness: b.harness,
                actor: "hook",
                title: b.harness + " session started"
              })
              return db
                .insert(sessions)
                .values({ ...data, projectId, id: newId(), harness: b.harness, externalSessionId, startedAt: now })
                .returning()
                .get()
            },
            ["sessions", "timeline"]
          )
    // Daemon scope survives the HTTP request and is interrupted on shutdown.
    yield* Effect.gen(function* () {
      if (session) {
        const branch = yield* Git.currentBranch(b.cwd).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.orElseSucceed(() => b.branch ?? null)
        )
        yield* run(
          projectId,
          (db) => {
            const node = branch
              ? db
                  .select()
                  .from(projectNodes)
                  .where(and(eq(projectNodes.projectId, projectId), eq(projectNodes.branch, branch)))
                  .get()
              : undefined
            db.update(sessions)
              .set({ branch })
              .where(and(eq(sessions.id, session.id), eq(sessions.cwd, session.cwd)))
              .run()
            if (node && !session.nodeId)
              db.update(sessions)
                .set({ nodeId: node.id })
                .where(and(eq(sessions.id, session.id), isNull(sessions.nodeId)))
                .run()
          },
          ["sessions"]
        )
      }
      yield* compiler.refresh(projectId)
      if (session && (b.event === "pre_compact" || b.event === "session_end"))
        yield* steward.trigger(projectId, { job: "digest" }, b.event === "pre_compact" ? "hook_precompact" : "hook_session_end", session.id)
    }).pipe(
      Effect.catchCause((c) => Effect.logWarning("Observer refresh failed", c)),
      Effect.forkIn(scope)
    )
    return { accepted: true, session }
  })

  // Only poll repositories that have opted in via init or emitted hooks.
  const startPolling = projects.list.pipe(
    Effect.flatMap((list) =>
      Effect.forEach(
        list.filter((p) => p.status === "active" && existsSync(join(p.repoPath, ".agentdesk/context.md"))),
        (p) => compiler.compileForProject(p.id).pipe(Effect.ignore)
      )
    ),
    Effect.ignore,
    Effect.repeat(Schedule.spaced("60 seconds")),
    Effect.delay("60 seconds"),
    Effect.forkIn(scope)
  )
  return {
    startPolling,
    ingest,
    list: (id: string) =>
      run(id, (db) => db.select().from(sessions).where(eq(sessions.projectId, id)).orderBy(desc(sessions.lastActivityAt)).all()),
    attach: (id: string, sessionId: string, nodeId: string | null) =>
      run(
        id,
        (db) => {
          if (nodeId !== null) requireNode(db, id, nodeId)
          const row = db
            .update(sessions)
            .set({ nodeId })
            .where(and(eq(sessions.projectId, id), eq(sessions.id, sessionId)))
            .returning()
            .get()
          if (!row) throw new NotFound({ entity: "session", id: sessionId })
          return row
        },
        ["sessions"]
      )
  }
})
export class Observer extends Context.Service<Observer, Effect.Success<typeof make>>()("agentdesk/Observer") {
  static layer = Layer.effect(Observer, make)
}
