import type { AgentSession, BoardStatus, Ticket } from "@agentdesk/contracts"

/**
 * What a job is doing, as the user thinks about it. Stored as the ticket's status, except
 * "needs_you", which is derived: an agent or workflow of the job is waiting on a decision.
 */
export type JobState = "needs_you" | "needs_review" | "running" | "queued" | "blocked" | "done"

export const JOB_STATES: ReadonlyArray<{ id: JobState; label: string; hint: string }> = [
  { id: "needs_you", label: "Needs you", hint: "An agent is waiting for your decision" },
  { id: "needs_review", label: "Needs review", hint: "The agent finished a turn with changes" },
  { id: "running", label: "Running", hint: "An agent is working on it" },
  { id: "queued", label: "Queued", hint: "Not started yet" },
  { id: "blocked", label: "Blocked", hint: "Parked until something else happens" },
  { id: "done", label: "Done", hint: "Finished" }
]

/** The states you can put a job in by hand, and the stored status each one means. */
export const SETTABLE_STATES: ReadonlyArray<{ status: BoardStatus; label: string }> = [
  { status: "todo", label: "Queued" },
  { status: "in_progress", label: "Running" },
  { status: "in_review", label: "Needs review" },
  { status: "blocked", label: "Blocked" },
  { status: "done", label: "Done" }
]

export const jobStateLabel = (state: JobState) => JOB_STATES.find((s) => s.id === state)!.label

export const jobState = (job: Pick<Ticket, "status" | "latestRun">, session?: Pick<AgentSession, "state">): JobState => {
  if (job.status === "done") return "done"
  if (job.status === "blocked") return "blocked"
  if (job.latestRun?.needsInput || session?.state === "waiting_for_approval") return "needs_you"
  if (job.status === "in_review") return "needs_review"
  if (job.status === "in_progress") return "running"
  return "queued"
}

/** Jobs grouped by state, in `JOB_STATES` order, most recently active first within a group. */
export const groupJobs = <T extends { readonly job: Pick<Ticket, "lastActivityAt">; readonly state: JobState }>(items: ReadonlyArray<T>) =>
  JOB_STATES.map((s) => ({
    ...s,
    items: items.filter((i) => i.state === s.id).sort((a, b) => b.job.lastActivityAt.localeCompare(a.job.lastActivityAt))
  })).filter((g) => g.items.length > 0)
