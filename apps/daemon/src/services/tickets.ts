import { type BoardStatus, CreateTicketBody, RunSummary, Ticket, UpdateTicketBody } from "@agentdesk/contracts"
import { agentSessions, projects, tickets, workflowRuns } from "@agentdesk/db"
import { and, desc, eq, inArray, isNotNull, notInArray, sql } from "drizzle-orm"
import { Context, Effect, Layer } from "effect"
import { BadRequest, type DbError, NotFound } from "../errors"
import { newId, nowIso } from "../util"
import { Activity } from "./activity"
import { Database, type DatabaseShape } from "./database"
import { Notices } from "./notices"

export interface TicketFilter {
  readonly projectId?: string
  readonly status?: BoardStatus
  readonly q?: string
  readonly pinned?: boolean
  /** true: board tickets only; false: threads only. */
  readonly tracked?: boolean
  readonly ids?: ReadonlyArray<string>
}

export interface TicketsShape {
  readonly list: (filter?: TicketFilter) => Effect.Effect<ReadonlyArray<Ticket>, DbError>
  readonly get: (id: string) => Effect.Effect<Ticket, NotFound | DbError>
  readonly create: (body: CreateTicketBody, actor?: string) => Effect.Effect<Ticket, NotFound | BadRequest | DbError>
  readonly update: (id: string, body: UpdateTicketBody, actor?: string) => Effect.Effect<Ticket, NotFound | BadRequest | DbError>
  readonly remove: (id: string) => Effect.Effect<void, NotFound | BadRequest | DbError>
}

export class Tickets extends Context.Service<Tickets, TicketsShape>()("agentdesk/Tickets") {}

const ACTIVE_SESSION_STATES = ["starting", "running", "waiting_for_approval", "idle"]

/** Build a safe FTS5 query: each token becomes a quoted prefix match. */
export const ftsQuery = (q: string) =>
  q
    .split(/\s+/)
    .map((t) => t.replace(/"/g, ""))
    .filter(Boolean)
    .map((t) => `"${t}"*`)
    .join(" ")

export const loadTickets = (database: DatabaseShape, filter: TicketFilter = {}) =>
  database.use((db): ReadonlyArray<Ticket> => {
    let idFilter: Array<string> | undefined = filter.ids ? [...filter.ids] : undefined
    if (filter.q?.trim()) {
      const q = filter.q.trim()
      const fts = ftsQuery(q)
      const ftsIds = fts
        ? (database.sqlite
            .prepare("SELECT t.id FROM tickets t JOIN tickets_fts f ON f.rowid = t.rowid WHERE tickets_fts MATCH ? LIMIT 500")
            .all(fts) as Array<{ id: string }>)
        : []
      const keyIds = database.sqlite
        .prepare(
          `SELECT t.id FROM tickets t JOIN projects p ON p.id = t.project_id
           WHERE upper(p.key || '-' || t.number) LIKE ? LIMIT 500`
        )
        .all(`%${q.toUpperCase()}%`) as Array<{ id: string }>
      const found = new Set([...ftsIds, ...keyIds].map((r) => r.id))
      idFilter = idFilter ? idFilter.filter((id) => found.has(id)) : [...found]
      if (idFilter.length === 0) return []
    }
    const where = and(
      // Rows without a project predate the removal of task sources and cannot be worked on.
      filter.projectId ? eq(tickets.projectId, filter.projectId) : isNotNull(tickets.projectId),
      filter.status ? eq(tickets.status, filter.status) : undefined,
      filter.pinned !== undefined ? eq(tickets.pinned, filter.pinned) : undefined,
      filter.tracked !== undefined ? eq(tickets.tracked, filter.tracked) : undefined,
      idFilter ? inArray(tickets.id, idFilter) : undefined
    )
    const rows = db
      .select({ t: tickets, projectKey: projects.key })
      .from(tickets)
      .innerJoin(projects, eq(projects.id, tickets.projectId))
      .where(where)
      .orderBy(tickets.sortOrder, desc(tickets.updatedAt))
      .all()
    if (rows.length === 0) return []
    const ids = rows.map((r) => r.t.id)

    const latestRuns = new Map<string, RunSummary>()
    for (const run of db
      .select()
      .from(workflowRuns)
      .where(inArray(workflowRuns.ticketId, ids))
      .orderBy(desc(workflowRuns.createdAt))
      .all()) {
      if (latestRuns.has(run.ticketId)) continue
      latestRuns.set(run.ticketId, {
        id: run.id,
        status: run.status as RunSummary["status"],
        activeStepId: run.activeStepId,
        needsInput: run.status === "waiting_for_approval"
      })
    }
    const activeSessions = new Map<string, { id: string; state: string }>()
    for (const s of db
      .select({ id: agentSessions.id, ticketId: agentSessions.ticketId, state: agentSessions.state })
      .from(agentSessions)
      .where(and(inArray(agentSessions.ticketId, ids), inArray(agentSessions.state, ACTIVE_SESSION_STATES)))
      .orderBy(desc(agentSessions.createdAt))
      .all()) {
      if (!activeSessions.has(s.ticketId)) activeSessions.set(s.ticketId, s)
    }

    return rows.map(({ t, projectKey }) => {
      const session = activeSessions.get(t.id)
      const run = latestRuns.get(t.id) ?? null
      return {
        id: t.id,
        projectId: t.projectId!,
        number: t.number,
        identifier: `${projectKey}-${t.number}`,
        title: t.title,
        description: t.description,
        acceptanceCriteria: t.acceptanceCriteria,
        status: t.status as BoardStatus,
        priority: t.priority as Ticket["priority"],
        harness: (t.harness as Ticket["harness"]) ?? null,
        model: t.model ?? null,
        effort: t.effort ?? null,
        permissionMode: (t.permissionMode as Ticket["permissionMode"]) ?? null,
        workflowId: t.workflowId,
        labels: t.labels ?? [],
        pinned: t.pinned,
        tracked: t.tracked,
        sortOrder: t.sortOrder,
        createdAt: t.createdAt,
        updatedAt: t.updatedAt,
        lastActivityAt: t.lastActivityAt,
        latestRun: run && session?.state === "waiting_for_approval" ? { ...run, needsInput: true } : run,
        activeSessionId: session?.id ?? null
      } satisfies Ticket
    })
  })

/** Allocate the next per-project ticket number atomically. Must run inside a transaction. */
export const nextTicketNumber = (database: DatabaseShape, projectId: string): number => {
  const row = database.sqlite
    .prepare("UPDATE projects SET ticket_counter = ticket_counter + 1 WHERE id = ? RETURNING ticket_counter")
    .get(projectId) as { ticket_counter: number } | undefined
  if (!row) throw new Error(`Project ${projectId} not found`)
  return row.ticket_counter
}

export const TicketsLive = Layer.effect(
  Tickets,
  Effect.gen(function* () {
    const database = yield* Database
    const { use, tx } = database
    const activity = yield* Activity
    const notices = yield* Notices

    const get = (id: string) =>
      loadTickets(database, { ids: [id] }).pipe(
        Effect.flatMap((r) => (r[0] ? Effect.succeed(r[0]) : Effect.fail(new NotFound({ entity: "ticket", id }))))
      )

    const ensureProject = (projectId: string) =>
      use((db) => db.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).get()).pipe(
        Effect.flatMap((p) => (p ? Effect.void : Effect.fail(new NotFound({ entity: "project", id: projectId }))))
      )

    /**
     * A ticket can change project only while nothing is working on it: a live agent or run
     * holds a worktree of the old project's repository.
     */
    const checkMovable = (t: Ticket) =>
      Effect.gen(function* () {
        if (t.activeSessionId) return yield* new BadRequest({ message: "Stop the active agent before changing the ticket's project" })
        const active = yield* use((db) =>
          db
            .select({ id: workflowRuns.id })
            .from(workflowRuns)
            .where(and(eq(workflowRuns.ticketId, t.id), notInArray(workflowRuns.status, ["completed", "failed", "cancelled"])))
            .get()
        )
        if (active) return yield* new BadRequest({ message: "Cancel the running workflow before changing the ticket's project" })
      })

    const create = Effect.fn("Tickets.create")(function* (body: CreateTicketBody, actor = "user") {
      yield* ensureProject(body.projectId)
      const id = newId()
      const now = yield* nowIso
      yield* Effect.annotateCurrentSpan({ ticketId: id, projectId: body.projectId })
      yield* tx((db) => {
        const number = nextTicketNumber(database, body.projectId)
        const minOrder =
          db
            .select({ m: sql<number>`coalesce(min(${tickets.sortOrder}), 0)` })
            .from(tickets)
            .where(and(eq(tickets.projectId, body.projectId), eq(tickets.status, body.status ?? "todo")))
            .get()?.m ?? 0
        db.insert(tickets)
          .values({
            id,
            projectId: body.projectId,
            number,
            title: body.title.trim(),
            description: body.description ?? "",
            acceptanceCriteria: body.acceptanceCriteria ?? "",
            status: body.status ?? "todo",
            priority: body.priority ?? "none",
            sourceKind: "local",
            harness: body.harness ?? null,
            model: body.model ?? null,
            effort: body.effort ?? null,
            permissionMode: body.permissionMode ?? null,
            workflowId: body.workflowId ?? null,
            labels: [...(body.labels ?? [])],
            pinned: false,
            tracked: body.tracked ?? true,
            sortOrder: minOrder - 1,
            createdAt: now,
            updatedAt: now,
            lastActivityAt: now
          })
          .run()
      })
      yield* activity.record({ kind: "ticket.created", message: `Created "${body.title}"`, ticketId: id, actor })
      yield* notices.publish({ topic: "tickets", ticketId: id })
      return yield* get(id)
    })

    const update = Effect.fn("Tickets.update")(function* (id: string, body: UpdateTicketBody, actor = "user") {
      yield* Effect.annotateCurrentSpan({ ticketId: id })
      const before = yield* get(id)
      const updatedAt = yield* nowIso
      if (body.projectId) yield* ensureProject(body.projectId)
      const move = body.projectId !== undefined && body.projectId !== before.projectId
      if (move) yield* checkMovable(before)
      yield* tx((db) =>
        db
          .update(tickets)
          .set({
            ...(body.title !== undefined && { title: body.title.trim() }),
            ...(body.description !== undefined && { description: body.description }),
            ...(body.acceptanceCriteria !== undefined && { acceptanceCriteria: body.acceptanceCriteria }),
            ...(body.status !== undefined && { status: body.status }),
            ...(body.priority !== undefined && { priority: body.priority }),
            ...(body.harness !== undefined && { harness: body.harness }),
            // Models are harness-specific: switching harness resets to that harness' default.
            ...(body.model !== undefined
              ? { model: body.model }
              : body.harness !== undefined && body.harness !== before.harness && { model: null }),
            // Effort levels are model-specific: a new harness or model starts from its default.
            ...(body.effort !== undefined
              ? { effort: body.effort }
              : ((body.harness !== undefined && body.harness !== before.harness) ||
                  (body.model !== undefined && body.model !== before.model)) && { effort: null }),
            ...(body.permissionMode !== undefined && { permissionMode: body.permissionMode }),
            ...(body.workflowId !== undefined && { workflowId: body.workflowId }),
            ...(body.labels !== undefined && { labels: [...body.labels] }),
            ...(body.pinned !== undefined && { pinned: body.pinned }),
            ...(body.tracked !== undefined && { tracked: body.tracked }),
            ...(body.sortOrder !== undefined && { sortOrder: body.sortOrder }),
            // A ticket takes the next number of the project it joins.
            ...(move && body.projectId && { projectId: body.projectId, number: nextTicketNumber(database, body.projectId) }),
            updatedAt
          })
          .where(eq(tickets.id, id))
          .run()
      )
      if (move) {
        const name = (projectId: string) =>
          use(
            (db) => db.select({ name: projects.name }).from(projects).where(eq(projects.id, projectId)).get()?.name ?? "a deleted project"
          )
        const from = yield* name(before.projectId)
        const to = yield* name(body.projectId!)
        yield* activity.record({
          kind: "ticket.project",
          message: `Moved from ${from} to ${to}`,
          ticketId: id,
          actor,
          data: { from: before.projectId, to: body.projectId }
        })
      }
      if (body.status !== undefined && body.status !== before.status) {
        yield* activity.record({
          kind: "ticket.status",
          message: `Moved from ${before.status} to ${body.status} (local board only)`,
          ticketId: id,
          actor,
          data: { from: before.status, to: body.status }
        })
      } else if (body.tracked !== undefined && body.tracked !== before.tracked) {
        yield* activity.record({
          kind: "ticket.tracked",
          message: body.tracked ? "Thread tracked on the board" : "Removed from the board (kept as a thread)",
          ticketId: id,
          actor
        })
      } else if (body.title !== undefined || body.description !== undefined || body.priority !== undefined) {
        yield* activity.record({ kind: "ticket.updated", message: "Ticket details updated", ticketId: id, actor })
      }
      yield* notices.publish({ topic: "tickets", ticketId: id })
      return yield* get(id)
    })

    const remove = Effect.fn("Tickets.remove")(function* (id: string) {
      const t = yield* get(id)
      if (t.activeSessionId) return yield* new BadRequest({ message: "Stop the active agent session first" })
      yield* tx((db) => {
        const runIds = db.select({ id: workflowRuns.id }).from(workflowRuns).where(eq(workflowRuns.ticketId, id)).all()
        if (runIds.length > 0) throw new Error("Ticket has workflow history; archive it (move to Done) instead")
        db.delete(agentSessions).where(eq(agentSessions.ticketId, id)).run()
        db.delete(tickets).where(eq(tickets.id, id)).run()
      }).pipe(Effect.mapError((e) => new BadRequest({ message: e.message })))
      yield* notices.publish({ topic: "tickets", ticketId: id })
    })

    return Tickets.of({
      list: (f) => loadTickets(database, f).pipe(Effect.withSpan("Tickets.list", { attributes: { ...f } })),
      get,
      create,
      update,
      remove
    })
  })
)
