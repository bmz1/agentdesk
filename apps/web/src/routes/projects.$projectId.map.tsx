import type { ObservedSession, ProjectNode, ResearchItem } from "@agentdesk/contracts"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { createFileRoute } from "@tanstack/react-router"
import {
  BookOpen,
  CheckCircle2,
  Circle,
  FlaskConical,
  GitFork,
  Lightbulb,
  MousePointer2,
  RefreshCw,
  Target,
  Terminal,
  XCircle
} from "lucide-react"
import { useReducer } from "react"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Citations } from "@/features/project/citations"
import { layout, neighbor, cardWidth, cardHeight } from "@/features/project/layout"
import { api } from "@/lib/api"
import { q } from "@/lib/queries"

export const Route = createFileRoute("/projects/$projectId/map")({ component: MindMap })
const icons = {
  goal: Target,
  task: Circle,
  decision: Lightbulb,
  exploration: FlaskConical,
  variant: GitFork,
  dead_end: XCircle,
  research: BookOpen
}
const kindOf = (item: ProjectNode | ResearchItem) => ("kind" in item ? item.kind : "research")
const done = (node: ProjectNode) => ["done", "merged"].includes(node.status)

function DiffStats({ node }: { node: ProjectNode }) {
  const { data } = useQuery(q.diff(node.projectId, node.workspaceId ?? ""))
  if (!data) return null
  return (
    <span className="font-mono text-[11px]">
      <span className="text-success">+{data.files.reduce((n, f) => n + f.additions, 0)}</span>{" "}
      <span className="text-danger">−{data.files.reduce((n, f) => n + f.deletions, 0)}</span>
    </span>
  )
}

type ActionState = { title: string; reason: string; command: string }
type Action = { type: "title" | "reason" | "command"; value: string }

function NodeActions({ node }: { node: ProjectNode }) {
  const id = node.projectId
  const qc = useQueryClient()
  const [state, dispatch] = useReducer((s: ActionState, a: Action) => ({ ...s, [a.type]: a.value }), { title: "", reason: "", command: "" })
  const done = () => void qc.invalidateQueries({ queryKey: ["projects", id] })
  const fork = useMutation({
    mutationFn: () => api.fork(id, node.id, state.title.trim()),
    onSuccess: (r) => {
      dispatch({ type: "title", value: "" })
      toast.success("Forked " + r.node.title + " on " + r.workspace.branch)
      done()
    },
    onError: (e) => toast.error(e.message)
  })
  const decide = useMutation({
    mutationFn: (outcome: "winner" | "park" | "dead_end") => api.decide(id, node.id, outcome, state.reason.trim() || undefined),
    onSuccess: () => {
      dispatch({ type: "reason", value: "" })
      done()
    },
    onError: (e) => toast.error(e.message)
  })
  const launch = useMutation({
    mutationFn: () => api.launch(id, node.id),
    onSuccess: (plan) => {
      const line =
        "cd " +
        plan.cwd +
        " && " +
        Object.entries(plan.env)
          .map(([k, v]) => k + "=" + v)
          .join(" ") +
        " " +
        plan.command.join(" ")
      dispatch({ type: "command", value: line })
      void navigator.clipboard?.writeText(line).then(() => toast.success("Launch command copied"))
      done()
    },
    onError: (e) => toast.error(e.message)
  })
  if (node.kind === "goal" && !node.workspaceId) return null
  return (
    <section className="space-y-3 border-t pt-4 text-xs" aria-label="Variant actions">
      <div className="flex gap-2">
        <Input
          aria-label="Variant title"
          placeholder="New variant title"
          className="h-8 min-w-0 flex-1"
          value={state.title}
          onChange={(e) => dispatch({ type: "title", value: e.target.value })}
        />
        <Button size="sm" variant="outline" disabled={!state.title.trim() || fork.isPending} onClick={() => fork.mutate()}>
          <GitFork />
          Fork
        </Button>
      </div>
      <Button size="sm" variant="outline" disabled={launch.isPending} onClick={() => launch.mutate()}>
        <Terminal />
        Launch command
      </Button>
      {state.command && (
        <pre className="rounded bg-bg-subtle p-2 font-mono text-[11px] whitespace-pre-wrap wrap-anywhere">{state.command}</pre>
      )}
      {node.kind === "variant" && (
        <div className="space-y-2">
          <Input
            aria-label="Decision reason"
            placeholder="Why? (required to park or reject)"
            className="h-8"
            value={state.reason}
            onChange={(e) => dispatch({ type: "reason", value: e.target.value })}
          />
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={decide.isPending} onClick={() => decide.mutate("winner")}>
              Choose
            </Button>
            <Button size="sm" variant="outline" disabled={decide.isPending || !state.reason.trim()} onClick={() => decide.mutate("park")}>
              Park
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={decide.isPending || !state.reason.trim()}
              onClick={() => decide.mutate("dead_end")}
            >
              Dead end
            </Button>
          </div>
        </div>
      )}
    </section>
  )
}

function Inspector({
  item,
  sessions,
  prerequisites
}: {
  item: ProjectNode | ResearchItem
  sessions: readonly ObservedSession[]
  prerequisites: readonly ProjectNode[]
}) {
  const id = item.projectId
  const qc = useQueryClient()
  const { data: sources } = useQuery(q.sources(id))
  const attach = useMutation({
    mutationFn: ({ sid, nodeId }: { sid: string; nodeId: string | null }) => api.attach(id, sid, nodeId),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["projects", id, "sessions"] }),
    onError: (e) => toast.error(e.message)
  })
  const status = useMutation({
    mutationFn: () => api.status(id, item.id, "kind" in item && done(item) ? "open" : "done"),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["projects", id] }),
    onError: (e) => toast.error(e.message)
  })
  const available = sessions.filter((s) => !s.nodeId)
  const assigned = sessions.filter((s) => s.nodeId === item.id)
  const node = "kind" in item ? item : null
  return (
    <aside className="min-w-0 space-y-5 border-t bg-bg p-5 lg:border-t-0 lg:border-l">
      <h3 className="flex items-center gap-2 text-xs font-medium text-fg-muted">
        <MousePointer2 className="size-3.5" />
        Node inspector
      </h3>
      <div className="space-y-2 wrap-anywhere">
        <Badge tone="accent">{kindOf(item).replace("_", " ")}</Badge>
        {node?.externalRef && <span className="ml-2 font-mono text-[11px] text-fg-muted">{node.externalRef}</span>}
        <h2 className="text-base leading-snug font-semibold">{item.title}</h2>
        {"finding" in item ? (
          <>
            <p className="whitespace-pre-wrap text-sm">{item.finding}</p>
            <Citations items={item.citations} sources={sources} />
          </>
        ) : (
          <>
            <p className="whitespace-pre-wrap text-[13px] leading-relaxed text-fg-muted">{item.summary || "No summary yet."}</p>
            {prerequisites.length > 0 && (
              <div className="space-y-1 text-xs">
                <h3 className="font-semibold">Prerequisites</h3>
                {prerequisites.map((n) => (
                  <p key={n.id}>
                    <Badge tone={done(n) ? "success" : "warning"}>{done(n) ? n.status : "waiting"}</Badge> {n.title}
                  </p>
                ))}
              </div>
            )}
            {item.outcomeReason && <p className="text-sm">{item.outcomeReason}</p>}
            {item.branch && (
              <p className="font-mono text-xs">
                {item.branch} · {item.headCommit?.slice(0, 8)}
              </p>
            )}
            {item.kind === "task" && item.status !== "merged" && (
              <Button variant="outline" disabled={status.isPending} onClick={() => status.mutate()}>
                <CheckCircle2 />
                {done(item) ? "Reopen task" : "Mark done"}
              </Button>
            )}
          </>
        )}
      </div>
      {node && <NodeActions key={node.id} node={node} />}
      {node &&
        (
          [
            ["Attached sessions", assigned],
            ["Unassigned sessions", available]
          ] as const
        ).map(([label, rows]) => (
          <section key={label} className="space-y-3 border-t pt-4">
            <h3 className="text-xs font-medium text-fg-muted">
              {label} · {rows.length}
            </h3>
            {rows.map((s) => (
              <div key={s.id} className="flex items-center gap-2 text-xs">
                <Terminal className="size-4 shrink-0 text-fg-muted" />
                <div className="min-w-0 flex-1">
                  <p className="truncate" title={s.externalSessionId}>
                    {s.harness} · {s.branch ?? s.state}
                  </p>
                  <p className="truncate text-fg-muted">{s.summary || s.externalSessionId}</p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={attach.isPending}
                  onClick={() => attach.mutate({ sid: s.id, nodeId: s.nodeId ? null : node.id })}
                >
                  {s.nodeId ? "Detach" : "Attach"}
                </Button>
              </div>
            ))}
          </section>
        ))}
      {!node && available.length > 0 && <p className="text-xs text-fg-muted">Select a project node to attach an unassigned session.</p>}
    </aside>
  )
}

function MindMap() {
  const { projectId: id } = Route.useParams()
  const { data: project } = useQuery(q.project(id))
  const { data: graph, error } = useQuery(q.graph(id))
  const { data: runs = [] } = useQuery(q.runs(id))
  const check = runs.find((r) => r.testStatus)
  const { data: research = [] } = useQuery(q.research(id))
  const { data: sessions = [] } = useQuery(q.sessions(id))
  const { data: brief = [] } = useQuery(q.brief(id))
  const { data: beads } = useQuery(q.beads(id))
  const qc = useQueryClient()
  const syncing = useMutation({
    mutationFn: () => api.syncBeads(id),
    onSuccess: (r) => {
      toast.success("Beads synced · " + (r.created + r.updated + r.removed + r.edges) + " changes")
      void qc.invalidateQueries({ queryKey: ["projects", id] })
    },
    onError: (e) => toast.error(e.message)
  })
  const [selected, dispatch] = useReducer((_: string, a: { type: "select"; id: string }) => a.id, "")
  if (!graph) return <p>{error?.message ?? "Loading map…"}</p>
  const { cards, paths, width, height } = layout(graph, research)
  const current = cards.find((c) => c.item.id === selected)?.item ?? cards[0]?.item
  const required = new Set(paths.filter((e) => e.to === current?.id && ["blocks", "depends_on"].includes(e.label)).map((e) => e.from))
  const tasks = graph.nodes.filter((n) => n.kind === "task")
  return (
    <div className="space-y-4">
      <section className="flex flex-wrap items-start justify-between gap-5 rounded-xl border bg-bg p-5">
        <div className="min-w-0 flex-1 basis-96">
          <h2 className="mb-1 text-xs font-semibold tracking-wider text-fg-muted uppercase">Living brief</h2>
          {brief.length ? (
            <ul className="max-w-3xl list-disc space-y-0.5 pl-4 text-sm leading-relaxed wrap-anywhere">
              {brief.map((b) => (
                <li key={b.id}>
                  {b.text} <span className="font-mono text-[11px] text-fg-muted">{b.ref}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="max-w-3xl text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere">
              {project?.brief || "Add a goal or paste your notes above to start the map."}
            </p>
          )}
        </div>
        <div className="flex gap-6">
          {[
            ["Ready", graph.unblockedTaskIds.length],
            ["Completed", tasks.filter(done).length],
            ["Unassigned", sessions.filter((s) => !s.nodeId).length]
          ].map(([label, n]) => (
            <div key={label} className="text-xs text-fg-muted">
              <strong className="block text-lg font-semibold text-fg tabular-nums">{n}</strong>
              {label}
            </div>
          ))}
        </div>
      </section>
      <div className="grid overflow-hidden rounded-xl border bg-bg lg:grid-cols-[minmax(0,1fr)_300px]">
        <section className="min-w-0">
          <header className="flex items-center justify-between border-b px-5 py-3">
            <h2 className="text-sm font-semibold">Feature mind map</h2>
            {check && (
              <Badge title={new Date(check.startedAt).toLocaleString()} tone={check.testStatus === "passed" ? "success" : "danger"}>
                Last checks {check.testStatus}
              </Badge>
            )}
            {beads?.available && (
              <Button
                variant="outline"
                className="h-7"
                disabled={syncing.isPending}
                onClick={() => syncing.mutate()}
                title="Tasks and dependencies come from Beads; pull the latest from bd ready"
              >
                <RefreshCw className={syncing.isPending ? "animate-spin" : undefined} />
                Sync Beads
              </Button>
            )}
            <span className="text-xs text-fg-muted">
              {graph.nodes.length} nodes · {research.length} {research.length === 1 ? "finding" : "findings"}
            </span>
          </header>
          <div
            className="grid max-h-[68vh] min-h-96 items-center overflow-auto bg-bg-subtle"
            style={{ backgroundImage: "radial-gradient(var(--border-strong) 0.9px, transparent 1px)", backgroundSize: "18px 18px" }}
          >
            {!current ? (
              <div className="p-10 text-center text-sm text-fg-muted">Your goals, tasks and findings will appear here.</div>
            ) : (
              <div
                className="relative mx-auto max-sm:flex max-sm:w-full! max-sm:flex-col max-sm:gap-3 max-sm:p-4 max-sm:h-auto!"
                style={{ width, height }}
              >
                <svg className="absolute inset-0 max-sm:hidden" width={width} height={height} aria-hidden="true">
                  {paths.map((e, i) => (
                    <path
                      key={i}
                      d={e.d}
                      stroke={e.from === current.id || e.to === current.id ? "var(--accent)" : "var(--border-strong)"}
                      strokeWidth={1.5}
                      strokeDasharray={e.label === "parent" ? undefined : "4 4"}
                      fill="none"
                    >
                      <title>{e.label}</title>
                    </path>
                  ))}
                </svg>
                {cards.map(({ item, x, y }, index) => {
                  const kind = kindOf(item)
                  const node = "kind" in item ? item : null
                  const Icon = node && done(node) ? CheckCircle2 : icons[kind]
                  const active = sessions.filter((s) => s.nodeId === item.id && s.state === "active")
                  const harness = active[0]?.harness ?? node?.harness
                  const state = node
                    ? node.kind === "task" && node.status === "open"
                      ? graph.unblockedTaskIds.includes(node.id)
                        ? "ready"
                        : "blocked"
                      : node.status
                    : "stale" in item && item.stale
                      ? "stale"
                      : "cited"
                  return (
                    <button
                      key={item.id}
                      aria-pressed={current.id === item.id}
                      tabIndex={current.id === item.id ? 0 : -1}
                      aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight Home End"
                      onKeyDown={(event) => {
                        if (
                          event.altKey ||
                          event.metaKey ||
                          event.ctrlKey ||
                          !["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)
                        )
                          return
                        event.preventDefault()
                        const next = neighbor(cards, index, event.key, getComputedStyle(event.currentTarget).position === "static")
                        const card = cards[next]
                        if (!card || next === index) return
                        event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")[next]?.focus()
                        dispatch({ type: "select", id: card.item.id })
                      }}
                      onClick={() => dispatch({ type: "select", id: item.id })}
                      className="absolute flex flex-col justify-between max-sm:static max-sm:w-full! max-sm:shrink-0 rounded-xl border border-border-strong bg-bg-elevated p-3 text-left shadow-xs transition-colors hover:border-accent focus-visible:outline-2 focus-visible:outline-accent aria-pressed:border-accent aria-pressed:ring-2 aria-pressed:ring-accent/20"
                      style={{ left: x, top: y, width: cardWidth, height: cardHeight }}
                    >
                      <span className="flex w-full items-center gap-1.5 text-xs font-medium text-fg-muted capitalize">
                        <Icon
                          className={
                            "size-4 " + (kind === "dead_end" ? "text-danger" : kind === "research" ? "text-success" : "text-accent")
                          }
                        />
                        {kind.replace("_", " ")}
                        {active.length > 0 && <span className="ml-auto text-success">● {active.length} live</span>}
                      </span>
                      <span className="line-clamp-2 text-[13px] leading-tight font-semibold wrap-anywhere">{item.title}</span>
                      <span className="flex items-center gap-2">
                        <Badge
                          tone={
                            state === "ready" || state === "done"
                              ? "success"
                              : state === "blocked" || state === "stale"
                                ? "warning"
                                : "neutral"
                          }
                        >
                          {state}
                        </Badge>
                        {harness && <span className="text-xs text-fg-muted">{harness}</span>}
                        {node?.workspaceId && <DiffStats node={node} />}
                      </span>
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        </section>
        {current ? (
          <Inspector key={current.id} item={current} sessions={sessions} prerequisites={graph.nodes.filter((n) => required.has(n.id))} />
        ) : (
          <div className="space-y-3 border-l p-5 text-xs text-fg-muted">
            <h3>Unassigned sessions</h3>
            {sessions
              .filter((s) => !s.nodeId)
              .map((s) => (
                <p key={s.id}>
                  {s.harness} · {s.branch}
                </p>
              ))}
            <p>Select a node to attach a session.</p>
          </div>
        )}
      </div>
    </div>
  )
}
