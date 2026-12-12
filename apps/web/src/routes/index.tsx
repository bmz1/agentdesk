import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { createFileRoute, Link } from "@tanstack/react-router"
import { FolderGit2, Plus } from "lucide-react"
import { useReducer } from "react"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input, Textarea } from "@/components/ui/input"
import { api } from "@/lib/api"
import { q } from "@/lib/queries"

export const Route = createFileRoute("/")({
  component: ProjectsHome
})

interface FormState {
  readonly name: string
  readonly repoPath: string
  readonly brief: string
}

type FormAction = { type: "setField"; field: keyof FormState; value: string } | { type: "reset" }

const EMPTY_FORM: FormState = { name: "", repoPath: "", brief: "" }

const formReducer = (state: FormState, action: FormAction): FormState => {
  switch (action.type) {
    case "setField":
      return { ...state, [action.field]: action.value }
    case "reset":
      return EMPTY_FORM
  }
}

function ProjectsHome() {
  const qc = useQueryClient()
  const { data: projects = [], isLoading } = useQuery(q.projects())
  const [form, dispatch] = useReducer(formReducer, EMPTY_FORM)

  const create = useMutation({
    mutationFn: api.createProject,
    onSuccess: () => {
      dispatch({ type: "reset" })
      void qc.invalidateQueries({ queryKey: ["projects"] })
      toast.success("Project registered")
    },
    onError: (e: Error) => toast.error(e.message)
  })

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!form.name.trim() || !form.repoPath.trim()) return
    create.mutate({ name: form.name.trim(), repoPath: form.repoPath.trim(), brief: form.brief.trim() || undefined })
  }

  return (
    <div className="space-y-8">
      <section className="space-y-3 rounded-xl border border-border bg-bg p-5">
        <div>
          <h1 className="text-base font-semibold">Register a project</h1>
          <p className="text-xs text-fg-muted">Point AgentDesk at a local Git repository and drop your initial goal or context notes.</p>
        </div>
        <form onSubmit={onSubmit} className="grid gap-3 md:grid-cols-2">
          <Input
            value={form.name}
            onChange={(e) => dispatch({ type: "setField", field: "name", value: e.target.value })}
            placeholder="Project / Feature name"
          />
          <Input
            value={form.repoPath}
            onChange={(e) => dispatch({ type: "setField", field: "repoPath", value: e.target.value })}
            placeholder="/path/to/local/git/repo"
          />
          <Textarea
            className="md:col-span-2"
            rows={3}
            value={form.brief}
            onChange={(e) => dispatch({ type: "setField", field: "brief", value: e.target.value })}
            placeholder="Initial context (goal, Jira keys, Confluence/Slack/GitHub links, notes)…"
          />
          <div className="flex justify-end md:col-span-2">
            <Button type="submit" disabled={create.isPending} className="gap-1.5">
              <Plus className="size-4" />
              {create.isPending ? "Registering…" : "Register project"}
            </Button>
          </div>
        </form>
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-medium text-fg-muted">Registered projects</h2>
        {isLoading ? (
          <p className="text-xs text-fg-muted">Loading projects…</p>
        ) : projects.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border p-8 text-center text-sm text-fg-muted">
            No projects yet. Register a local repository above or run{" "}
            <code className="rounded bg-bg px-1.5 py-0.5 font-mono text-xs">agentdesk init</code> in a repo.
          </div>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {projects.map((p) => (
              <Link
                key={p.id}
                to="/projects/$projectId"
                params={{ projectId: p.id }}
                className="flex flex-col gap-2 rounded-xl border border-border bg-bg p-4 transition-colors hover:border-accent/50"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-medium">
                    <FolderGit2 className="size-4 text-accent" />
                    <span>{p.name}</span>
                  </div>
                  <Badge tone="outline">{p.key}</Badge>
                </div>
                {p.brief && <p className="line-clamp-2 text-xs text-fg-muted">{p.brief}</p>}
                <p className="truncate font-mono text-[11px] text-fg-muted">{p.repoPath}</p>
              </Link>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}
