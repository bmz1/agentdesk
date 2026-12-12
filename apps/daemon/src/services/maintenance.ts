import { observedSessions, stewardRuns } from "@agentdesk/db"
import { and, eq, inArray, lt } from "drizzle-orm"
import { Clock, Context, Duration, Effect, Layer, Schedule } from "effect"
import { DaemonConfig } from "../config"
import type { DbError } from "../errors"
import { Database } from "./database"

export interface MaintenanceShape {
  /** Prune old ended observed sessions and completed steward runs outside the retention window. */
  readonly pruneHistory: Effect.Effect<number, DbError>
}

const TERMINAL_STEWARD = ["completed", "failed", "cancelled"]

export class Maintenance extends Context.Service<Maintenance, MaintenanceShape>()("agentdesk/Maintenance") {
  static readonly layer = Layer.effect(
    Maintenance,
    Effect.gen(function* () {
      const config = yield* DaemonConfig
      const { use, sqlite } = yield* Database

      const pruneHistory = Effect.gen(function* () {
        const cutoff = new Date((yield* Clock.currentTimeMillis) - config.retentionDays * 86_400_000).toISOString()
        const pruned = yield* use((db) => {
          const runs = db
            .delete(stewardRuns)
            .where(and(inArray(stewardRuns.status, TERMINAL_STEWARD), lt(stewardRuns.startedAt, cutoff)))
            .run().changes
          const sessions = db
            .delete(observedSessions)
            .where(and(eq(observedSessions.state, "ended"), lt(observedSessions.lastActivityAt, cutoff)))
            .run().changes
          return runs + sessions
        })
        yield* Effect.annotateCurrentSpan({ cutoff, pruned })
        return pruned
      }).pipe(Effect.withSpan("Maintenance.pruneHistory"))

      yield* Effect.gen(function* () {
        const pruned = yield* pruneHistory
        if (pruned > 0) yield* Effect.logInfo(`retention: pruned ${pruned} history rows older than ${config.retentionDays} days`)
        yield* Effect.sync(() => sqlite.pragma("wal_checkpoint(TRUNCATE)"))
      }).pipe(
        Effect.withSpan("Maintenance.daily"),
        Effect.catch((e) => Effect.logWarning("maintenance failed", e)),
        Effect.repeat(Schedule.spaced(Duration.hours(24))),
        Effect.delay(Duration.minutes(1)),
        Effect.forkScoped
      )

      return Maintenance.of({ pruneHistory })
    })
  )
}
