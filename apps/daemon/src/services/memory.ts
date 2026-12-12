import { readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { type ApprovalDecision, MemoryProposal, type Project, type ProjectMemory } from "@agentdesk/contracts"
import { approvals, projectMemory } from "@agentdesk/db"
import { and, eq, isNull } from "drizzle-orm"
import { Context, Effect, Layer, Option, Schema } from "effect"
import { BadRequest, Conflict, type DbError, NotFound } from "../errors"
import { nowIso } from "../util"
import { Activity } from "./activity"
import { Approvals } from "./approvals"
import { Database } from "./database"
import { Notices } from "./notices"
import { Projects } from "./projects"
import { Tickets } from "./tickets"
import { AGENT_DIR } from "./workspaces"

/** Where an agent writes its proposed memory, relative to its working directory. Git-excluded in every worktree. */
export const MEMORY_FILE = `${AGENT_DIR}/memory.md`
/** Memory goes into every prompt: keep it small enough to stay useful. */
export const MAX_MEMORY_CHARS = 20_000

/** The project context appended to every agent's instructions: its goal and its memory. */
export const projectInstructions = (project: Pick<Project, "name" | "brief">, memory: string) =>
  [
    `# Project: ${project.name}`,
    project.brief.trim() ? `## Goal\n${project.brief.trim()}` : "",
    `## Project memory\nDurable notes shared by every agent working on this project, approved by the user.\n\n${memory.trim() || "(empty)"}`,
    `## Updating the memory\nIf you learned something durable that the next agent on this project should know (a decision, a convention, how the architecture fits together, a gotcha), write the complete updated memory as Markdown to \`${MEMORY_FILE}\` in your working directory before you finish your turn. Keep what is still true, edit what changed, and stay concise. Never record task progress, temporary state or secrets. The user reviews every proposal. Do not create the file when nothing durable changed.`
  ]
    .filter(Boolean)
    .join("\n\n")

/** Reads and removes an agent's proposal file. Undefined when there is none or it is empty. */
export const takeProposalFile = (cwd: string): string | undefined => {
  const path = join(cwd, MEMORY_FILE)
  let content: string
  try {
    content = readFileSync(path, "utf8")
  } catch {
    return undefined
  }
  rmSync(path, { force: true })
  return content.trim() || undefined
}

export interface MemoryShape {
  readonly get: (projectId: string) => Effect.Effect<ProjectMemory, NotFound | DbError>
  readonly set: (projectId: string, content: string, actor: string) => Effect.Effect<ProjectMemory, NotFound | BadRequest | DbError>
  /** Goal and memory for the project, ready to append to an agent's instructions. */
  readonly instructionsFor: (project: Project) => Effect.Effect<string, DbError>
  /**
   * After a turn: turn the agent's proposal file (if any) into a "memory" approval. A newer
   * proposal for the same project supersedes a pending one.
   */
  readonly collectProposal: (input: {
    sessionId: string
    ticketId: string
    cwd: string
  }) => Effect.Effect<void, NotFound | BadRequest | DbError>
  /** Apply or reject a proposal. Refuses to overwrite memory that changed since the proposal was made. */
  readonly resolve: (
    approvalId: string,
    decision: ApprovalDecision,
    actor: string,
    note?: string
  ) => Effect.Effect<void, NotFound | Conflict | BadRequest | DbError>
}

export class Memory extends Context.Service<Memory, MemoryShape>()("agentdesk/Memory") {}

const decodeProposal = Schema.decodeUnknownOption(MemoryProposal)

export const MemoryLive = Layer.effect(
  Memory,
  Effect.gen(function* () {
    const { use } = yield* Database
    const projects = yield* Projects
    const tickets = yield* Tickets
    const approvalStore = yield* Approvals
    const activity = yield* Activity
    const notices = yield* Notices

    const read = (projectId: string) => use((db) => db.select().from(projectMemory).where(eq(projectMemory.projectId, projectId)).get())

    const get = Effect.fn("Memory.get")(function* (projectId: string) {
      yield* projects.get(projectId)
      const row = yield* read(projectId)
      return {
        projectId,
        content: row?.content ?? "",
        updatedBy: row?.updatedBy ?? null,
        updatedAt: row?.updatedAt ?? null
      } satisfies ProjectMemory
    })

    const set = Effect.fn("Memory.set")(function* (projectId: string, content: string, actor: string) {
      yield* projects.get(projectId)
      const text = content.trim()
      if (text.length > MAX_MEMORY_CHARS) {
        return yield* new BadRequest({ message: `Project memory is limited to ${MAX_MEMORY_CHARS.toLocaleString("en")} characters` })
      }
      const updatedAt = yield* nowIso
      yield* use((db) =>
        db
          .insert(projectMemory)
          .values({ projectId, content: text, updatedBy: actor, updatedAt })
          .onConflictDoUpdate({ target: projectMemory.projectId, set: { content: text, updatedBy: actor, updatedAt } })
          .run()
      )
      yield* notices.publish({ topic: "projects" })
      return yield* get(projectId)
    })

    const instructionsFor = (project: Project) =>
      read(project.id).pipe(Effect.map((row) => projectInstructions(project, row?.content ?? "")))

    const pendingFor = (projectId: string) =>
      use((db) =>
        db
          .select()
          .from(approvals)
          .where(and(eq(approvals.kind, "memory"), isNull(approvals.decision)))
          .all()
          .filter((a) => {
            const proposal = decodeProposal(a.details)
            return Option.isSome(proposal) && proposal.value.projectId === projectId
          })
      )

    const collectProposal = Effect.fn("Memory.collectProposal")(function* (input: { sessionId: string; ticketId: string; cwd: string }) {
      const content = takeProposalFile(input.cwd)
      if (!content) return
      const ticket = yield* tickets.get(input.ticketId)
      const project = yield* projects.forTicket(ticket)
      const previous = (yield* read(project.id))?.content ?? ""
      if (content === previous) return
      if (content.length > MAX_MEMORY_CHARS) {
        yield* activity.record({
          kind: "memory.rejected",
          message: `Ignored a memory proposal over ${MAX_MEMORY_CHARS.toLocaleString("en")} characters`,
          ticketId: ticket.id,
          actor: "system",
          data: { sessionId: input.sessionId, length: content.length }
        })
        return
      }
      for (const stale of yield* pendingFor(project.id)) {
        yield* approvalStore.record(stale.id, "deny", "system", "Superseded by a newer proposal").pipe(Effect.ignore)
      }
      yield* approvalStore.create({
        ticketId: ticket.id,
        kind: "memory",
        title: `Update ${project.name} memory`,
        details: { projectId: project.id, sessionId: input.sessionId, previous, content } satisfies MemoryProposal
      })
      yield* activity.record({
        kind: "memory.proposed",
        message: "Agent proposed a project memory update",
        ticketId: ticket.id,
        actor: "agent",
        data: { sessionId: input.sessionId }
      })
      yield* notices.publish({ topic: "approvals", ticketId: ticket.id })
    })

    const resolve = Effect.fn("Memory.resolve")(function* (approvalId: string, decision: ApprovalDecision, actor: string, note?: string) {
      const approval = yield* approvalStore.get(approvalId)
      const proposal = decodeProposal(approval.details)
      if (approval.kind !== "memory" || Option.isNone(proposal)) {
        return yield* new BadRequest({ message: "Not a memory proposal" })
      }
      const { projectId, sessionId, previous, content } = proposal.value
      if (decision === "allow") {
        const current = (yield* read(projectId))?.content ?? ""
        if (current !== previous) {
          return yield* new Conflict({
            message: "The project memory changed after this proposal was made. Deny it, or edit the memory yourself."
          })
        }
      }
      yield* approvalStore.record(approvalId, decision, actor, note)
      if (decision === "allow") yield* set(projectId, content, `agent:${sessionId}`)
      yield* activity.record({
        kind: decision === "allow" ? "memory.updated" : "memory.declined",
        message: decision === "allow" ? "Project memory updated from an agent's proposal" : "Memory proposal declined",
        ticketId: approval.ticketId,
        actor
      })
      yield* notices.publish({ topic: "approvals", ticketId: approval.ticketId })
    })

    return Memory.of({ get, set, instructionsFor, collectProposal, resolve })
  })
)
