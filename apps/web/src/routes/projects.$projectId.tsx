import { useQuery } from "@tanstack/react-query"
import { createFileRoute, Link } from "@tanstack/react-router"
import { ArrowLeft, GitBranch, Layers } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { q } from "@/lib/queries"

export const Route = createFileRoute("/projects/$projectId")({
  component: ProjectDetail
})

function ProjectDetail() {
  const { projectId } = Route.useParams()
  const { data: project, isLoading } = useQuery(q.project(projectId))
  const { data: workspaces = [] } = useQuery(q.projectWorkspaces(projectId))

  if (isLoading) return <p className="text-sm text-fg-muted">Loading project…</p>
  if (!project) return <p className="text-sm text-danger">Project not found.</p>

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="space-y-1">
          <Link to="/" className="inline-flex items-center gap-1 text-xs text-fg-muted hover:text-fg">
            <ArrowLeft className="size-3.5" />
            Projects
          </Link>
          <div className="flex items-center gap-2">
            <h1 className="text-lg font-semibold">{project.name}</h1>
            <Badge tone="outline">{project.key}</Badge>
            <Badge>{project.status}</Badge>
          </div>
          <p className="font-mono text-xs text-fg-muted">
            {project.repoPath} · default branch {project.defaultBranch}
          </p>
        </div>
      </div>

      {project.brief && (
        <section className="rounded-xl border border-border bg-bg p-4">
          <h2 className="mb-1 text-xs font-medium uppercase tracking-wide text-fg-muted">Living Brief</h2>
          <p className="whitespace-pre-wrap text-sm">{project.brief}</p>
        </section>
      )}

      <section className="grid gap-4 md:grid-cols-3">
        <div className="rounded-xl border border-dashed border-border bg-bg-subtle p-4">
          <div className="flex items-center gap-2 text-sm font-medium">
            <Layers className="size-4 text-accent" />
            Feature Mind Map
          </div>
          <p className="mt-1 text-xs text-fg-muted">
            Goal, explorations, POC variants, dead ends, and remaining tasks arrive in Phases 1–2.
          </p>
        </div>
        <div className="rounded-xl border border-dashed border-border bg-bg-subtle p-4">
          <div className="text-sm font-medium">Unified Timeline</div>
          <p className="mt-1 text-xs text-fg-muted">
            Chronological stream of intakes, pinned source changes, harness sessions, and Git commits.
          </p>
        </div>
        <div className="rounded-xl border border-dashed border-border bg-bg-subtle p-4">
          <div className="flex items-center gap-2 text-sm font-medium">
            <GitBranch className="size-4 text-accent" />
            Worktrees ({workspaces.length})
          </div>
          <p className="mt-1 text-xs text-fg-muted">Isolated branches allocated for parallel variants and tasks.</p>
        </div>
      </section>
    </div>
  )
}
