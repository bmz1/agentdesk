import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { createFileRoute } from "@tanstack/react-router"
import { FileText, Pin, RefreshCw, Search } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { api } from "@/lib/api"
import { useDeferredValue, useReducer } from "react"
import { Badge } from "@/components/ui/badge"
import { Input, Select } from "@/components/ui/input"
import { Citations } from "@/features/project/citations"
import { q } from "@/lib/queries"
export const Route = createFileRoute("/projects/$projectId/research")({ component: Research })

function Research() {
  const { projectId: id } = Route.useParams()
  const [state, dispatch] = useReducer(
    (s: { search: string; node: string; history: boolean }, a: { type: "search" | "node"; value: string } | { type: "history" }) =>
      a.type === "history" ? { ...s, history: !s.history } : { ...s, [a.type]: a.value },
    { search: "", node: "", history: false }
  )
  const query = useDeferredValue(state.search)
  const { data: sources = [], error: sourceError } = useQuery(q.sources(id))
  const qc = useQueryClient()
  const refreshing = useMutation({
    mutationFn: () => api.refreshSources(id),
    onSuccess: ([run]) => {
      toast.success("Sources refreshed · " + (run?.mutationsCount ?? 0) + " changes")
      void qc.invalidateQueries({ queryKey: ["projects", id] })
    },
    onError: (e) => toast.error(e.message)
  })
  const { data: items = [], isLoading, error } = useQuery(q.research(id, query, state.history))
  const { data: graph } = useQuery(q.graph(id))
  const { data: context, error: contextError } = useQuery(q.context(id, state.node || undefined))
  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
      <div className="min-w-0 space-y-4">
        <section className="rounded-xl border bg-bg p-5">
          <h2 className="mb-4 text-base font-semibold">Research vault</h2>
          <label className="relative block">
            <Search className="absolute top-2.5 left-3 size-4 text-fg-muted" />
            <Input
              type="search"
              aria-label="Search research"
              placeholder="Search findings…"
              className="h-9 bg-bg-elevated pl-9"
              value={state.search}
              onChange={(e) => dispatch({ type: "search", value: e.target.value })}
            />
          </label>
          <label className="mt-3 flex items-center gap-2 text-xs text-fg-muted">
            <input type="checkbox" checked={state.history} onChange={() => dispatch({ type: "history" })} />
            Include superseded and retired findings
          </label>
          {!items.length && (
            <p className="pt-4 text-sm text-fg-muted">
              {error?.message ??
                (isLoading
                  ? "Searching…"
                  : query
                    ? "No matching research."
                    : "Findings from the Steward and your cited notes appear here.")}
            </p>
          )}
          {items.map((item) => (
            <article key={item.id} className={"mt-4 border-t pt-4 wrap-anywhere" + (item.invalidatedAt ? " opacity-60" : "")}>
              <h3 className="text-sm font-semibold">
                {item.title} <Badge tone="outline">{item.ref}</Badge>{" "}
                {item.invalidatedAt ? (
                  <Badge title={item.invalidationReason ?? undefined}>{item.supersededBy ? "Superseded" : "Retired"}</Badge>
                ) : (
                  item.stale && <Badge tone="warning">Cited code changed</Badge>
                )}
              </h3>
              <p className="mt-1 text-[13px] leading-relaxed whitespace-pre-wrap text-fg-muted">{item.finding}</p>
              <Citations items={item.citations} sources={sources} />
              <p className="mt-1 text-[11px] text-fg-muted">
                Since {item.validFrom.slice(0, 10)}
                {item.invalidatedAt && " until " + item.invalidatedAt.slice(0, 10) + " · " + item.invalidationReason}
                {item.verifiedAt && " · re-checked " + item.verifiedAt.slice(0, 10)}
              </p>
            </article>
          ))}
        </section>
        <section className="rounded-xl border bg-bg p-5">
          <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold">
            <Pin className="size-4" />
            Pinned sources · {sources.length}
            {sources.some((s) => s.kind !== "note") && (
              <Button
                variant="outline"
                className="ml-auto h-7"
                disabled={refreshing.isPending}
                onClick={() => refreshing.mutate()}
                title="Re-read pinned references through the Steward's MCP tools"
              >
                <RefreshCw className={refreshing.isPending ? "animate-spin" : undefined} />
                Refresh
              </Button>
            )}
          </h2>
          {!sources.length && (
            <p className="text-sm text-fg-muted">{sourceError?.message ?? "Paste notes or links into the context bar to pin them."}</p>
          )}
          {sources.map((s) => (
            <details key={s.id} className="border-b py-3 text-[13px] wrap-anywhere last:border-b-0">
              <summary className="cursor-pointer">
                <Badge>{s.kind}</Badge> {s.title}{" "}
                {s.driftDetected ? (
                  <Badge tone="warning">Drift</Badge>
                ) : (
                  s.kind !== "note" && !s.lastSyncedAt && <Badge tone="outline">Reference only</Badge>
                )}
              </summary>
              {/^https?:\/\//i.test(s.ref) && (
                <a className="mt-2 block text-accent hover:underline" href={s.ref} target="_blank" rel="noopener noreferrer">
                  {s.ref}
                </a>
              )}
              <p className="mt-2 whitespace-pre-wrap text-fg-muted">
                {s.kind === "note" ? s.rawSnapshot : s.summary || "No snapshot available. Paste the relevant text to add it directly."}
              </p>
              {s.kind !== "note" && s.rawSnapshot && (
                <details className="mt-2">
                  <summary>Snapshot</summary>
                  <p className="whitespace-pre-wrap">{s.rawSnapshot}</p>
                </details>
              )}
            </details>
          ))}
        </section>
      </div>
      <section className="min-w-0 rounded-xl border bg-bg lg:sticky lg:top-4">
        <header className="space-y-3 border-b p-4">
          <h2 className="flex items-center gap-2 font-mono text-xs">
            <FileText className="size-4 text-accent" />
            .agentdesk/context.md <span className="ml-auto text-fg-muted">{context?.charCount ?? 0} / 3200</span>
          </h2>
          <Select
            aria-label="Preview focus"
            className="w-full"
            value={state.node}
            onChange={(e) => dispatch({ type: "node", value: e.target.value })}
          >
            <option value="">Default worktree</option>
            {graph?.nodes.map((n) => (
              <option key={n.id} value={n.id}>
                {n.title}
              </option>
            ))}
          </Select>
        </header>
        <pre className="max-h-[65vh] overflow-auto rounded-b-xl bg-bg-subtle p-5 font-mono text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere">
          {contextError?.message ?? context?.content ?? "Compiling…"}
        </pre>
      </section>
    </div>
  )
}
