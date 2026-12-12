import type { AgentSession, Approval } from "@agentdesk/contracts"
import { isSessionUnread } from "@/lib/agent-state"

/** One thing on the Today list: a decision to make, or an agent update to read. */
export type ReviewItem =
  | { readonly kind: "approval"; readonly id: string; readonly at: string; readonly approval: Approval; readonly session?: AgentSession }
  | { readonly kind: "session"; readonly id: string; readonly at: string; readonly session: AgentSession }

/**
 * Pending approvals first (oldest blocker first), then sessions that need a look, newest first.
 * A session blocked on an approval is represented by that approval, never twice.
 */
export const reviewItems = (
  approvals: ReadonlyArray<Approval>,
  sessions: ReadonlyArray<AgentSession>,
  seen: Record<string, number>
): Array<ReviewItem> => {
  const byId = new Map(sessions.map((s) => [s.id, s]))
  const covered = new Set(approvals.map((a) => a.sessionId).filter(Boolean))
  const decisions: Array<ReviewItem> = [...approvals]
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map((approval) => ({
      kind: "approval",
      id: `approval:${approval.id}`,
      at: approval.createdAt,
      approval,
      session: approval.sessionId ? byId.get(approval.sessionId) : undefined
    }))
  const updates: Array<ReviewItem> = sessions
    .filter((s) => !covered.has(s.id) && (s.state === "waiting_for_approval" || isSessionUnread(s, seen)))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .map((session) => ({ kind: "session", id: `session:${session.id}`, at: session.updatedAt, session }))
  return [...decisions, ...updates]
}

/** Items handled this visit stay listed, struck through, so the list does not jump under the pointer. */
export const withHandled = (live: ReadonlyArray<ReviewItem>, handled: ReadonlyMap<string, ReviewItem>) => {
  const done = [...handled.values()].map((item) => ({ item, done: true }))
  return [...done, ...live.filter((i) => !handled.has(i.id)).map((item) => ({ item, done: false }))]
}

export const greeting = (hour: number) =>
  hour < 5 ? "Good evening" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening"

/** A one-line, human summary of an approval's payload (a shell command, a file, a question). */
export const approvalSummary = (details: unknown): string | undefined => {
  if (typeof details === "string") return details
  if (!details || typeof details !== "object") return undefined
  const d = details as Record<string, unknown>
  for (const key of ["command", "question", "path", "file_path", "url", "description"]) {
    const v = d[key]
    if (typeof v === "string" && v.trim()) return v
  }
  const input = d.input
  if (input && typeof input === "object") return approvalSummary(input)
  return undefined
}
