import type { TimelineEvent } from "@agentdesk/contracts"
import { type Db, timelineEvents as events } from "@agentdesk/db"
import { and, desc, eq, isNull } from "drizzle-orm"
import { Context, Effect, Layer } from "effect"
import { BadRequest } from "../errors"
import { projectStore, requireNode } from "./project-store"
type Entry = Pick<TimelineEvent, "actor" | "kind" | "title"> & Partial<Pick<TimelineEvent, "nodeId" | "detail" | "harness" | "citations">>
export function append(db: Db, projectId: string, event: Entry) {
  if (event.nodeId != null) requireNode(db, projectId, event.nodeId)
  return db
    .insert(events)
    .values({ ...event, projectId, at: new Date().toISOString(), citations: [...(event.citations ?? [])] })
    .returning()
    .get()
}

const make = Effect.gen(function* () {
  const run = yield* projectStore
  return {
    append: (id: string, event: Entry) => run(id, (db) => append(db, id, event), ["timeline"]),
    list: (id: string, { nodeId, kind, actor, all, limit = "50" }: Record<string, string> = {}) =>
      run(id, (db) => {
        const n = Number(limit)
        if (!Number.isSafeInteger(n) || n < 1 || n > 500) throw new BadRequest({ message: "limit must be 1–500" })
        return db
          .select()
          .from(events)
          .where(
            and(
              eq(events.projectId, id),
              nodeId ? eq(events.nodeId, nodeId) : undefined,
              kind ? eq(events.kind, kind) : undefined,
              actor ? eq(events.actor, actor) : undefined,
              // Events collapsed by consolidation are reachable with all=1 or through their summary.
              all === "1" ? undefined : isNull(events.summaryId)
            )
          )
          .orderBy(desc(events.at), desc(events.id))
          .limit(n)
          .all()
      })
  }
})
export class Timeline extends Context.Service<Timeline, Effect.Success<typeof make>>()("agentdesk/Timeline") {
  static layer = Layer.effect(Timeline, make)
}
