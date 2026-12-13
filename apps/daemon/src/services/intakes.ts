import { Projects } from "./projects"
import type { CreateProjectBody, CreateIntakeBody, ProjectIntake } from "@agentdesk/contracts"
import { projectIntakes as intakes, pinnedSources } from "@agentdesk/db"
import { and, desc, eq } from "drizzle-orm"
import { Context, Effect, Layer } from "effect"
import { BadRequest, NotFound } from "../errors"
import { recordIntake } from "./assembly"
import { projectStore } from "./project-store"
import { Steward } from "./steward"
import { ContextCompiler } from "./context-compiler"
import { Database } from "./database"

const make = Effect.gen(function* () {
  const projects = yield* Projects
  const scope = yield* Effect.scope
  const run = yield* projectStore
  const steward = yield* Steward
  const compiler = yield* ContextCompiler
  const database = yield* Database
  yield* database.use((db) => db.update(intakes).set({ status: "failed" }).where(eq(intakes.status, "processing")).run())

  const assemble = Effect.fn(function* (id: string, intakeId: string) {
    const row = yield* run(
      id,
      (db) => {
        const key = and(eq(intakes.projectId, id), eq(intakes.id, intakeId))
        const intake = db.select().from(intakes).where(key).get()
        if (!intake) throw new NotFound({ entity: "intake", id: intakeId })
        if (!["pending", "failed"].includes(intake.status)) throw new BadRequest({ message: "Intake is already processing or assembled" })
        return db.update(intakes).set({ status: "processing", stewardRunId: null }).where(key).returning().get() as ProjectIntake
      },
      ["intakes"]
    )
    yield* steward.assemble(row).pipe(
      Effect.catchCause(() =>
        run(
          id,
          (db) => {
            db.update(intakes)
              .set({ status: "failed" })
              .where(and(eq(intakes.id, intakeId), eq(intakes.status, "processing")))
              .run()
          },
          ["intakes"]
        ).pipe(Effect.andThen(compiler.refresh(id)), Effect.ignore)
      ),
      Effect.forkIn(scope)
    )
    return row
  })
  const create = Effect.fn(function* (id: string, b: CreateIntakeBody) {
    if (!b.rawInput.trim()) return yield* new BadRequest({ message: "Enter project context" })
    const row = yield* run(id, (db) => recordIntake(db, id, b.rawInput), ["intakes", "sources", "timeline"])
    return b.assemble === false ? row : yield* assemble(id, row.id)
  })
  const register = Effect.fn("Intakes.register")(function* (body: CreateProjectBody) {
    const { project, intake } = yield* projects.register(body)
    if (intake) yield* assemble(project.id, intake.id)
    return project
  })
  return {
    register,
    create,
    assemble,
    list: (id: string) =>
      run(id, (db) => db.select().from(intakes).where(eq(intakes.projectId, id)).orderBy(desc(intakes.createdAt)).all()),
    sources: (id: string) =>
      run(id, (db) =>
        db
          .select()
          .from(pinnedSources)
          .where(eq(pinnedSources.projectId, id))
          .orderBy(desc(pinnedSources.createdAt), pinnedSources.ref)
          .all()
      )
  }
})
export class Intakes extends Context.Service<Intakes, Effect.Success<typeof make>>()("agentdesk/Intakes") {
  static layer = Layer.effect(Intakes, make)
}
