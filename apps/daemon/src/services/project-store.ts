import type { ChangeNotice } from "@agentdesk/contracts"
import { type Db, projects, projectNodes } from "@agentdesk/db"
import { and, eq } from "drizzle-orm"
import { Effect } from "effect"
import { BadRequest, NotFound } from "../errors"
import { Database } from "./database"
import { Notices } from "./notices"

export function requireNode(db: Db, projectId: string, id: string) {
  const node = db
    .select()
    .from(projectNodes)
    .where(and(eq(projectNodes.projectId, projectId), eq(projectNodes.id, id)))
    .get()
  if (!node) throw new NotFound({ entity: "node", id })
  return node
}

// Share the synchronous transaction with Steward so a rejected reference rolls back the entire patch.
export const projectStore = Effect.gen(function* () {
  const database = yield* Database
  const notices = yield* Notices
  const run = <T>(projectId: string, fn: (db: Db) => T, topics: ChangeNotice["topic"][] = []) =>
    database
      .tx((db) => {
        if (!db.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).get())
          throw new NotFound({ entity: "project", id: projectId })
        return fn(db)
      })
      .pipe(
        Effect.mapError((e) => (e.cause instanceof NotFound || e.cause instanceof BadRequest ? e.cause : e)),
        Effect.tap(() => Effect.forEach(topics, (topic) => notices.publish({ topic, projectId })))
      )
  return run
})
