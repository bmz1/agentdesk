import { describe, expect, it } from "@effect/vitest"
import { observedSessions, stewardRuns } from "@agentdesk/db"
import { eq } from "drizzle-orm"
import { Duration, Effect } from "effect"
import { TestClock } from "effect/testing"
import { toHttpError } from "../src/http/respond"
import { Database } from "../src/services/database"
import { Maintenance } from "../src/services/maintenance"
import { Projects } from "../src/services/projects"
import { Workspaces } from "../src/services/workspaces"
import { makeRepo, TestApp } from "./support"

describe("typed errors & project lookup", () => {
  it.effect("services fail with tagged errors that map exhaustively to HTTP", () =>
    Effect.gen(function* () {
      const notFound = yield* Effect.flip(Projects.use((p) => p.get("missing")))
      expect(notFound).toMatchObject({ _tag: "NotFound", entity: "project", id: "missing" })
      expect(toHttpError(notFound).status).toBe(404)

      const badRepo = yield* Effect.flip(Projects.use((p) => p.create({ name: "x", repoPath: "/does/not/exist" })))
      expect(badRepo._tag).toBe("BadRequest")
      expect(toHttpError(badRepo).status).toBe(400)
    }).pipe(Effect.provide(TestApp()))
  )

  it.effect("resolves a project from its repo path or any allocated worktree", () =>
    Effect.gen(function* () {
      const repo = makeRepo()
      const project = yield* Projects.use((p) => p.create({ name: "Extension", repoPath: repo, defaultHarness: "mock" }))
      const foundRepo = yield* Projects.use((p) => p.forCwd(repo))
      expect(foundRepo?.id).toBe(project.id)

      const ws = yield* Workspaces.use((w) => w.allocate({ project, slug: "variant-a" }))
      const foundWorktree = yield* Projects.use((p) => p.forCwd(ws.path))
      expect(foundWorktree?.id).toBe(project.id)
      expect(yield* Projects.use((p) => p.forCwd("/tmp"))).toBeUndefined()
    }).pipe(Effect.provide(TestApp()))
  )
})

describe("time-dependent behaviour on the Effect Clock (TestClock)", () => {
  it.effect("daily maintenance prunes ended observed sessions and terminal steward runs past retentionDays", () =>
    Effect.gen(function* () {
      const p = yield* Projects.use((x) => x.create({ name: "Ret", repoPath: makeRepo() }))
      const { use } = yield* Database
      const at = new Date(0).toISOString()

      yield* use((db) => {
        db.insert(observedSessions)
          .values({
            id: "os1",
            projectId: p.id,
            harness: "claude",
            externalSessionId: "ext-1",
            cwd: p.repoPath,
            state: "ended",
            lastDigestCursor: 0,
            summary: "",
            startedAt: at,
            lastActivityAt: at
          })
          .run()
        db.insert(stewardRuns)
          .values({
            id: "sr1",
            projectId: p.id,
            job: "digest",
            trigger: "hook_session_end",
            harness: "mock",
            status: "completed",
            inputSummary: "",
            mutationsCount: 1,
            startedAt: at,
            finishedAt: at
          })
          .run()
      })

      yield* TestClock.adjust(Duration.days(29))
      expect(yield* use((db) => db.select().from(stewardRuns).where(eq(stewardRuns.id, "sr1")).all())).toHaveLength(1)
      expect(yield* use((db) => db.select().from(observedSessions).where(eq(observedSessions.id, "os1")).all())).toHaveLength(1)

      yield* TestClock.adjust(Duration.days(2))
      expect(yield* use((db) => db.select().from(stewardRuns).where(eq(stewardRuns.id, "sr1")).all())).toEqual([])
      expect(yield* use((db) => db.select().from(observedSessions).where(eq(observedSessions.id, "os1")).all())).toEqual([])
      expect(yield* Maintenance.use((m) => m.pruneHistory)).toBe(0)
    }).pipe(Effect.provide(TestApp({ retentionDays: 30 })))
  )
})
