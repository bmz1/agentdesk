import type { ProjectStatus } from "@agentdesk/contracts"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { createFileRoute, Link } from "@tanstack/react-router"
import { MessagesSquare, Plus, Settings, SquarePen } from "lucide-react"
import { toast } from "sonner"
import { HarnessIcon, SessionStateBadge } from "@/components/status"
import { Button } from "@/components/ui/button"
import { Select, Textarea } from "@/components/ui/input"
import { EmptyState, Spinner } from "@/components/ui/misc"
import { JobList } from "@/features/jobs/job-list"
import { ProjectMemory } from "@/features/projects/project-memory"
import { ticketSession } from "@/lib/agent-state"
import { api } from "@/lib/api"
import { q } from "@/lib/queries"
import { useUi } from "@/lib/store"
import { useDraft } from "@/lib/use-draft"
import { relativeTime } from "@/lib/utils"

export const Route = createFileRoute("/projects/$projectId")({
  loader: ({ context, params }) => context.queryClient.ensureQueryData(q.project(params.projectId)),
  component: ProjectPage
})

const STATUSES: ReadonlyArray<{ id: ProjectStatus; label: string }> = [
  { id: "active", label: "Active" },
  { id: "paused", label: "Paused" },
  { id: "done", label: "Done" }
]

/** A project is a goal: its brief and memory, the jobs that move it forward, and one-off sessions. */
function ProjectPage() {
  const { projectId } = Route.useParams()
  const qc = useQueryClient()
  const project = useQuery(q.project(projectId))
  const tickets = useQuery(q.tickets({ projectId }))
  const sessions = useQuery(q.sessions(false))
  const projects = useQuery(q.projects())
  const openCreate = useUi((s) => s.openCreateTicket)
  const update = useMutation({
    mutationFn: (b: { brief?: string; status?: ProjectStatus }) => api.updateProject(projectId, b),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["projects"] }),
    onError: (e: Error) => toast.error("Couldn't update the project", { description: e.message })
  })

  if (project.isPending) {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner />
      </div>
    )
  }
  if (!project.data) return <EmptyState title="Project not found" />
  const p = project.data
  const jobs = (tickets.data ?? []).filter((t) => t.tracked)
  const oneOff = (tickets.data ?? [])
    .filter((t) => !t.tracked)
    .map((ticket) => ({ ticket, session: ticketSession(ticket, sessions.data ?? []) }))
    .sort((a, b) => b.ticket.lastActivityAt.localeCompare(a.ticket.lastActivityAt))

  return (
    <div className="flex h-full flex-col" data-testid="project-page">
      <header className="drag-region flex h-11 shrink-0 items-center gap-2 border-b px-4">
        <h1 className="no-drag text-[13px] font-semibold">{p.name}</h1>
        <span className="font-mono text-[11px] text-fg-subtle">{p.key}</span>
        <Select
          className="no-drag ml-1 h-6 w-24 text-xs"
          value={p.status}
          onChange={(e) => update.mutate({ status: e.target.value as ProjectStatus })}
          aria-label="Project status"
          data-testid="project-status"
        >
          {STATUSES.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </Select>
        <div className="flex-1" />
        <div className="no-drag flex items-center gap-1.5">
          <Button size="sm" variant="secondary" onClick={() => openCreate(projectId, "thread")} data-testid="project-new-session">
            <MessagesSquare /> New session
          </Button>
          <Button size="sm" onClick={() => openCreate(projectId, "ticket")} data-testid="project-new-job">
            <Plus /> New job
          </Button>
          <Button variant="ghost" size="icon" asChild>
            <Link to="/projects/$projectId/settings" params={{ projectId }} aria-label="Project settings">
              <Settings />
            </Link>
          </Button>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto grid max-w-6xl gap-8 px-8 py-8 lg:grid-cols-[minmax(0,1fr)_360px]">
          <div className="min-w-0 space-y-8">
            <Brief key={p.id} value={p.brief} onSave={(brief) => update.mutate({ brief })} />

            <section>
              <h2 className="mb-2 px-3 text-[14px] font-medium">Jobs</h2>
              <JobList
                jobs={jobs}
                sessions={sessions.data ?? []}
                projects={projects.data}
                empty={
                  <button
                    type="button"
                    onClick={() => openCreate(projectId, "ticket")}
                    className="flex w-full items-center gap-3 rounded-xl border border-dashed px-3 py-4 text-left text-[13px] text-fg-muted hover:bg-fg/[0.03] hover:text-fg"
                  >
                    <Plus className="size-4" />
                    <span>
                      <span className="block font-medium text-fg">Start a job</span>A goal an agent works toward, with its state tracked
                      until it's done.
                    </span>
                  </button>
                }
              />
            </section>

            <section>
              <h2 className="mb-2 px-3 text-[14px] font-medium">Sessions</h2>
              {oneOff.length === 0 ? (
                <p className="px-3 text-[13px] text-fg-subtle">
                  One-off conversations with an agent.{" "}
                  <button
                    type="button"
                    className="text-fg-muted underline-offset-2 hover:underline"
                    onClick={() => openCreate(projectId, "thread")}
                  >
                    Start one
                  </button>
                </p>
              ) : (
                <ul className="flex flex-col gap-px" data-testid="session-list">
                  {oneOff.map(({ ticket, session }) => (
                    <li key={ticket.id}>
                      <Link
                        to="/issues/$ticketId"
                        params={{ ticketId: ticket.id }}
                        search={{ tab: "agent", ...(session && { session: session.id }) }}
                        className="flex items-center gap-3 rounded-xl px-3 py-2.5 text-[13px] hover:bg-fg/[0.04]"
                        data-testid="session-row"
                      >
                        {session ? <HarnessIcon harness={session.harness} /> : <SquarePen className="size-4 text-fg-subtle" />}
                        <span className="min-w-0 flex-1 truncate">{ticket.title}</span>
                        {session && <SessionStateBadge state={session.state} compact />}
                        <time className="w-16 shrink-0 text-right text-[11px] text-fg-subtle" title={ticket.lastActivityAt}>
                          {relativeTime(ticket.lastActivityAt)}
                        </time>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
          <aside className="min-w-0 space-y-4 lg:sticky lg:top-0 lg:self-start">
            <ProjectMemory projectId={projectId} />
          </aside>
        </div>
      </div>
    </div>
  )
}

/** The project's goal, edited in place and saved when you leave the field. */
const Brief = ({ value, onSave }: { value: string; onSave: (brief: string) => void }) => {
  const [draft, setDraft] = useDraft(value)
  return (
    <section>
      <h2 className="mb-1 px-3 text-[12px] text-fg-subtle">Goal</h2>
      <Textarea
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => draft.trim() !== value && onSave(draft)}
        rows={Math.min(8, Math.max(2, draft.split("\n").length))}
        placeholder="What is this project for? Every agent in it sees this."
        className="resize-none border-transparent bg-transparent px-3 text-[18px] leading-snug font-medium tracking-tight shadow-none hover:border-border focus:border-border"
        data-testid="project-brief-inline"
      />
    </section>
  )
}
