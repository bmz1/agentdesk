import type { TimelineEvent } from "@agentdesk/contracts"
import { useQuery } from "@tanstack/react-query"
import { createFileRoute } from "@tanstack/react-router"
import { BookOpen, GitCommitHorizontal, Inbox, Link2, Milestone, Terminal } from "lucide-react"
import { useReducer } from "react"
import { Citations } from "@/features/project/citations"
import { q } from "@/lib/queries"

export const Route = createFileRoute("/projects/$projectId/timeline")({ component: Timeline })
const icons = {
  Intake: Inbox,
  Source: Link2,
  Session: Terminal,
  Git: GitCommitHorizontal,
  Decision: Milestone,
  Research: BookOpen,
  Other: Milestone
}
function category(e: TimelineEvent, decisions: Set<string>): keyof typeof icons {
  if (e.kind === "context_assembled" || e.kind === "intake_submitted") return "Intake"
  if (e.kind.startsWith("source_")) return "Source"
  if (e.kind.startsWith("session_")) return "Session"
  if (e.actor === "git" || e.kind === "commit_landed") return "Git"
  if (e.kind === "variant_decided" || decisions.has(e.nodeId ?? "")) return "Decision"
  if (e.kind === "research_captured") return "Research"
  return "Other"
}
function Timeline() {
  const { projectId: id } = Route.useParams()
  const { data: events = [], error, isLoading } = useQuery(q.timeline(id))
  const { data: graph } = useQuery(q.graph(id))
  const { data: sources } = useQuery(q.sources(id))
  const [filter, dispatch] = useReducer((_: string, a: { type: "filter"; value: string }) => a.value, "All")
  const decisions = new Set(graph?.nodes.filter((n) => n.kind === "decision" || n.kind === "dead_end").map((n) => n.id))
  const rows = events.filter((e) => filter === "All" || category(e, decisions) === filter)
  return (
    <section className="mx-auto max-w-4xl rounded-xl border bg-bg p-5 md:p-7">
      <h2 className="text-base font-semibold">Unified timeline</h2>
      <div className="my-4 flex flex-wrap gap-1">
        {["All", ...Object.keys(icons)].map((label) => (
          <button
            className="rounded-full px-3 py-1.5 text-xs text-fg-muted hover:bg-bg-muted aria-pressed:bg-fg aria-pressed:text-bg"
            key={label}
            aria-pressed={filter === label}
            onClick={() => dispatch({ type: "filter", value: label })}
          >
            {label}
          </button>
        ))}
      </div>
      {!rows.length && (
        <p className="py-8 text-sm text-fg-muted">{error?.message ?? (isLoading ? "Loading timeline…" : "No matching events yet.")}</p>
      )}
      <ol>
        {rows.map((e) => {
          const Icon = icons[category(e, decisions)]
          return (
            <li key={e.id} className="relative ml-4 border-l pb-6 pl-7 last:border-transparent last:pb-0">
              <span className="absolute -left-4 grid size-8 place-items-center rounded-full border bg-bg-elevated text-accent">
                <Icon className="size-4" />
              </span>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-sm font-semibold wrap-anywhere">{e.title}</h3>
                <time className="text-xs text-fg-muted tabular-nums" dateTime={e.at}>
                  {new Date(e.at).toLocaleString()}
                </time>
              </div>
              <p className="text-xs text-fg-muted">
                {e.actor} · {e.kind.replaceAll("_", " ")} {e.harness && " · " + e.harness}
              </p>
              {e.detail && <p className="mt-2 text-[13px] whitespace-pre-wrap wrap-anywhere">{e.detail}</p>}
              <Citations items={e.citations} sources={sources} />
            </li>
          )
        })}
      </ol>
    </section>
  )
}
