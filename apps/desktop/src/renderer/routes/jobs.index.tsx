import { useQuery } from "@tanstack/react-query"
import { createFileRoute } from "@tanstack/react-router"
import { ListChecks, Plus } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Select } from "@/components/ui/input"
import { EmptyState, Spinner } from "@/components/ui/misc"
import { JobList } from "@/features/jobs/job-list"
import { q } from "@/lib/queries"
import { useUi } from "@/lib/store"

interface JobsSearch {
  project?: string
}

export const Route = createFileRoute("/jobs/")({
  validateSearch: (s: Record<string, unknown>): JobsSearch => ({
    project: typeof s.project === "string" && s.project ? s.project : undefined
  }),
  loader: ({ context }) => context.queryClient.ensureQueryData(q.tickets({ tracked: true })),
  component: Jobs
})

/** Every job across projects, grouped by what needs you first. */
function Jobs() {
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const tickets = useQuery(q.tickets({ tracked: true }))
  const sessions = useQuery(q.sessions(false))
  const projects = useQuery(q.projects())
  const openCreate = useUi((s) => s.openCreateTicket)
  const jobs = (tickets.data ?? []).filter((t) => !search.project || t.projectId === search.project)
  return (
    <div className="flex h-full flex-col" data-testid="jobs-page">
      <header className="drag-region flex h-11 shrink-0 items-center gap-2 border-b px-4">
        <h1 className="no-drag text-[13px] font-semibold">Jobs</h1>
        <div className="flex-1" />
        <Select
          className="no-drag h-6 text-xs"
          value={search.project ?? ""}
          onChange={(e) => void navigate({ search: { project: e.target.value || undefined }, replace: true })}
          aria-label="Filter jobs by project"
        >
          <option value="">All projects</option>
          {(projects.data ?? []).map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </Select>
        <Button size="sm" className="no-drag" onClick={() => openCreate(search.project, "ticket")} data-testid="jobs-new">
          <Plus /> New job
        </Button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-4xl px-6 py-6">
          {tickets.isPending ? (
            <Spinner />
          ) : (
            <JobList
              jobs={jobs}
              sessions={sessions.data ?? []}
              projects={projects.data}
              showProject={!search.project}
              empty={
                <EmptyState icon={<ListChecks />} title="No jobs yet">
                  A job is a goal an agent works toward in a project. Its state is tracked until it's done.
                </EmptyState>
              }
            />
          )}
        </div>
      </div>
    </div>
  )
}
