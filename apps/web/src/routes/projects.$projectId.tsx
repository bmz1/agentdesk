import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { createFileRoute, Link, Outlet } from "@tanstack/react-router"
import { ArrowUp, ChevronRight, GitBranch, History, Library, Network, Plus, LoaderCircle, TriangleAlert, Columns2 } from "lucide-react"
import { useReducer } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/input"
import { api } from "@/lib/api"
import { q } from "@/lib/queries"

export const Route = createFileRoute("/projects/$projectId")({ component: ProjectDetail })

function Intake({ id, harness }: { id: string; harness: string }) {
  const qc = useQueryClient()
  const [draft, dispatch] = useReducer(
    (_: string, a: { type: "draft"; value: string } | { type: "clear" }) => (a.type === "clear" ? "" : a.value),
    ""
  )
  const { data: rows = [] } = useQuery(q.intakes(id))
  const { data: runs = [] } = useQuery(q.runs(id))
  const busy = rows.filter((r) => r.status === "processing").length
  const waiting = rows.filter((r) => r.status === "failed" || r.status === "pending")
  const submit = useMutation({
    mutationFn: (retry: string | null) => (retry ? api.retryIntake(id, retry) : api.intake(id, draft)),
    onSuccess: (_, retry) => {
      if (!retry) dispatch({ type: "clear" })
      void qc.invalidateQueries({ queryKey: ["projects", id] })
    },
    onError: (e) => toast.error(e.message)
  })
  return (
    <section className="space-y-2">
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (draft.trim() && !submit.isPending) submit.mutate(null)
        }}
        className="flex items-center gap-3 rounded-xl border bg-bg-elevated p-2 pl-4 shadow-xs focus-within:border-accent"
      >
        <Plus className="size-4 shrink-0 text-fg-muted" />
        <Textarea
          aria-label="Add context"
          accessKey="i"
          rows={draft ? 3 : 1}
          className="min-w-0 flex-1 border-0 bg-transparent px-0 focus:ring-0"
          placeholder="Add context, Jira keys, links or notes…"
          value={draft}
          disabled={submit.isPending}
          onChange={(e) => dispatch({ type: "draft", value: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) e.currentTarget.form?.requestSubmit()
          }}
        />
        <span className="hidden text-xs text-fg-muted md:inline">{harness} · ⌘ / Ctrl ↵</span>
        <Button type="submit" disabled={!draft.trim() || submit.isPending} className="h-8">
          <ArrowUp />
          Assemble
        </Button>
      </form>
      {busy > 0 && (
        <p role="status" className="flex items-center gap-2 text-xs text-fg-muted">
          <LoaderCircle className="size-4 animate-spin" />
          Assembling context with {harness}…
        </p>
      )}
      {waiting.map((row) => (
        <div key={row.id} className="flex items-center gap-3 rounded-lg border bg-bg p-3 text-xs">
          <div className="min-w-0 flex-1">
            <p>{row.status === "failed" ? "Assembly failed. Your notes are saved." : "Awaiting assembly"}</p>
            <p className="truncate text-fg-muted">{row.rawInput}</p>
            {row.status === "failed" && (
              <p className="wrap-anywhere text-danger">{runs.find((r) => r.id === row.stewardRunId)?.error?.split("\n")[0]}</p>
            )}
          </div>
          <Button variant="outline" disabled={submit.isPending} onClick={() => submit.mutate(row.id)}>
            {row.status === "failed" ? "Retry" : "Assemble"}
          </Button>
        </div>
      ))}
    </section>
  )
}

function DriftAlerts({ id }: { id: string }) {
  const qc = useQueryClient()
  const { data: sources = [] } = useQuery(q.sources(id))
  const ack = useMutation({
    mutationFn: (source: string) => api.acknowledgeDrift(id, source),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["projects", id] }),
    onError: (e) => toast.error(e.message)
  })
  const drifted = sources.filter((s) => s.driftDetected)
  if (!drifted.length) return null
  return (
    <section role="alert" aria-label="Drift alerts" className="space-y-2 rounded-xl border border-warning/40 bg-warning/10 p-3 text-[13px]">
      {drifted.map((s) => (
        <div key={s.id} className="flex items-start gap-3">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" />
          <div className="min-w-0 flex-1 wrap-anywhere">
            <p className="font-medium">
              {s.title} changed since work started
              {s.title !== s.ref && <span className="ml-1 font-mono text-xs text-fg-muted">{s.ref}</span>}
            </p>
            <p className="text-fg-muted">{s.driftSummary}</p>
          </div>
          <Button variant="outline" className="h-7" disabled={ack.isPending} onClick={() => ack.mutate(s.id)}>
            Acknowledge
          </Button>
        </div>
      ))}
    </section>
  )
}

function ProjectDetail() {
  const { projectId } = Route.useParams()
  const { data: p, isLoading, error } = useQuery(q.project(projectId))
  if (!p) return <p>{isLoading ? "Loading project…" : (error?.message ?? "Project unavailable")}</p>
  return (
    <div className="space-y-4" key={p.id}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm">
          <Link to="/" className="text-fg-muted hover:text-fg">
            Projects
          </Link>
          <ChevronRight className="size-4 text-fg-muted" />
          <h1 className="text-xl font-semibold tracking-tight">{p.name}</h1>
        </div>
        <span className="flex items-center gap-1.5 font-mono text-xs text-fg-muted" title={p.repoPath}>
          <GitBranch className="size-3.5" />
          {p.defaultBranch} · {p.key}
        </span>
      </div>
      <Intake id={p.id} harness={p.stewardHarness ?? p.defaultHarness} />
      <DriftAlerts id={p.id} />
      <nav className="flex gap-5 border-b text-[13px] font-medium text-fg-muted" aria-label="Project views">
        {(
          [
            { to: "/projects/$projectId/map", title: "Mind map", icon: Network },
            { to: "/projects/$projectId/timeline", title: "Timeline", icon: History },
            { to: "/projects/$projectId/research", title: "Research", icon: Library },
            { to: "/projects/$projectId/compare", title: "Compare", icon: Columns2 }
          ] as const
        ).map(({ to, title, icon: Icon }) => (
          <Link
            className="flex items-center gap-2 border-b-2 border-transparent py-2 hover:text-fg aria-[current=page]:border-accent aria-[current=page]:text-fg"
            key={to}
            to={to}
            params={{ projectId }}
          >
            <Icon className="size-4" />
            {title}
          </Link>
        ))}
      </nav>
      <Outlet />
    </div>
  )
}
