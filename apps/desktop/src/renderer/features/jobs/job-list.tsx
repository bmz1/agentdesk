import type { AgentSession, Project, Ticket } from "@agentdesk/contracts"
import { Link } from "@tanstack/react-router"
import { ChevronDown, CircleCheck, CircleDashed, CircleDot, CircleSlash, Eye, Hand } from "lucide-react"
import { useState } from "react"
import { HarnessIcon } from "@/components/status"
import { ticketSession } from "@/lib/agent-state"
import { groupJobs, type JobState, jobState } from "@/lib/job-state"
import { cn, relativeTime } from "@/lib/utils"

export const JobStateIcon = ({ state, className }: { state: JobState; className?: string }) => {
  const cls = cn("size-4 shrink-0", className)
  switch (state) {
    case "needs_you":
      return <Hand className={cn(cls, "text-warning")} />
    case "needs_review":
      return <Eye className={cn(cls, "text-info")} />
    case "running":
      return <CircleDot className={cn(cls, "text-accent")} />
    case "queued":
      return <CircleDashed className={cn(cls, "text-fg-subtle")} />
    case "blocked":
      return <CircleSlash className={cn(cls, "text-danger")} />
    case "done":
      return <CircleCheck className={cn(cls, "text-success")} />
  }
}

/** Jobs grouped by state (attention first). Done jobs fold away. */
export const JobList = ({
  jobs,
  sessions,
  projects,
  showProject = false,
  empty
}: {
  jobs: ReadonlyArray<Ticket>
  sessions: ReadonlyArray<AgentSession>
  projects?: ReadonlyArray<Project>
  showProject?: boolean
  empty?: React.ReactNode
}) => {
  const [showDone, setShowDone] = useState(false)
  const items = jobs.map((job) => {
    const session = ticketSession(job, sessions)
    return { job, session, state: jobState(job, session) }
  })
  const groups = groupJobs(items)
  if (groups.length === 0) return <>{empty}</>
  return (
    <div className="space-y-5" data-testid="job-list">
      {groups.map((group) => {
        const folded = group.id === "done" && !showDone
        return (
          <section key={group.id} data-testid={`job-group-${group.id}`}>
            <h3 className="mb-1 flex items-center gap-2 px-3 text-[12px] text-fg-subtle" title={group.hint}>
              {group.id === "done" ? (
                <button type="button" onClick={() => setShowDone((v) => !v)} className="flex items-center gap-1 hover:text-fg">
                  <ChevronDown className={cn("size-3 transition-transform", folded && "-rotate-90")} />
                  {group.label}
                </button>
              ) : (
                group.label
              )}
              <span className="tabular-nums">{group.items.length}</span>
            </h3>
            {!folded && (
              <ul className="flex flex-col gap-px">
                {group.items.map(({ job, session, state }) => (
                  <li key={job.id}>
                    <Link
                      to="/issues/$ticketId"
                      params={{ ticketId: job.id }}
                      className="group flex items-center gap-3 rounded-xl px-3 py-2.5 text-[13px] transition-colors hover:bg-fg/[0.04]"
                      data-testid="job-row"
                    >
                      <JobStateIcon state={state} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{job.title}</span>
                        {(session?.statusDetail || session?.plan?.current) && (
                          <span className="mt-0.5 block truncate text-[12px] text-fg-subtle">
                            {session.statusDetail ?? session.plan?.current}
                          </span>
                        )}
                      </span>
                      {session?.plan && (
                        <span className="hidden shrink-0 items-center gap-1.5 text-[11px] text-fg-subtle tabular-nums sm:flex">
                          <span className="h-1 w-12 overflow-hidden rounded-full bg-bg-muted">
                            <span
                              className="block h-full bg-success"
                              style={{ width: `${(session.plan.done / session.plan.total) * 100}%` }}
                            />
                          </span>
                          {session.plan.done}/{session.plan.total}
                        </span>
                      )}
                      {session && <HarnessIcon harness={session.harness} />}
                      {showProject && (
                        <span className="max-w-32 shrink-0 truncate text-[12px] text-fg-subtle">
                          {projects?.find((p) => p.id === job.projectId)?.name}
                        </span>
                      )}
                      <span className="w-14 shrink-0 text-right font-mono text-[11px] text-fg-subtle">{job.identifier}</span>
                      <time className="w-16 shrink-0 text-right text-[11px] text-fg-subtle" title={job.lastActivityAt}>
                        {relativeTime(job.lastActivityAt)}
                      </time>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )
      })}
    </div>
  )
}
