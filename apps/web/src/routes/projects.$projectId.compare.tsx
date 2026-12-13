import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { createFileRoute } from "@tanstack/react-router"
import { Columns2, LoaderCircle } from "lucide-react"
import { useReducer } from "react"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { DiffViewer } from "@/features/diff/diff-viewer"
import { api } from "@/lib/api"
import { q } from "@/lib/queries"

export const Route = createFileRoute("/projects/$projectId/compare")({ component: Compare })

function VariantDiff({ projectId, workspaceId }: { projectId: string; workspaceId: string | null }) {
  const { data, error } = useQuery(q.diff(projectId, workspaceId ?? ""))
  if (!workspaceId) return <p className="text-xs text-fg-muted">No worktree yet.</p>
  if (!data) return <p className="text-xs text-fg-muted">{error?.message ?? "Loading diff…"}</p>
  return <DiffViewer diff={data} />
}

function Compare() {
  const { projectId: id } = Route.useParams()
  const qc = useQueryClient()
  const { data: graph } = useQuery(q.graph(id))
  const { data: comparisons = [] } = useQuery(q.comparisons(id))
  const [selected, toggle] = useReducer(
    (s: readonly string[], nodeId: string) => (s.includes(nodeId) ? s.filter((x) => x !== nodeId) : [...s, nodeId]),
    []
  )
  const run = useMutation({
    mutationFn: () => api.compare(id, [...selected]),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["projects", id] }),
    onError: (e) => toast.error(e.message)
  })
  const candidates = graph?.nodes.filter((n) => n.kind === "variant" || n.kind === "exploration") ?? []
  const latest = comparisons[0]
  const nodes = new Map(graph?.nodes.map((n) => [n.id, n]))
  const columns = latest?.nodeIds.map((nodeId) => nodes.get(nodeId)).filter((n) => !!n) ?? []
  return (
    <div className="space-y-4">
      <section className="rounded-xl border bg-bg p-5">
        <h2 className="mb-3 flex items-center gap-2 text-base font-semibold">
          <Columns2 className="size-4" />
          Compare variants
        </h2>
        {!candidates.length && <p className="text-sm text-fg-muted">Fork a variant from a node on the mind map to compare approaches.</p>}
        <div className="flex flex-wrap gap-2">
          {candidates.map((n) => (
            <label key={n.id} className="flex items-center gap-2 rounded-lg border px-3 py-1.5 text-[13px]">
              <input type="checkbox" checked={selected.includes(n.id)} onChange={() => toggle(n.id)} />
              {n.title}
              <Badge tone={n.status === "dead_end" ? "danger" : n.status === "parked" ? "warning" : "neutral"}>{n.status}</Badge>
            </label>
          ))}
        </div>
        <Button className="mt-3" disabled={selected.length < 2 || run.isPending} onClick={() => run.mutate()}>
          {run.isPending && <LoaderCircle className="animate-spin" />}
          Compare {selected.length || ""}
        </Button>
      </section>
      {latest && (
        <section className="space-y-4 rounded-xl border bg-bg p-5">
          <p className="text-sm">{latest.summary}</p>
          {latest.recommendation && <p className="text-sm font-medium">Recommendation: {latest.recommendation}</p>}
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead>
                <tr className="border-b">
                  <th className="py-2 pr-4 font-medium text-fg-muted">Criterion</th>
                  {columns.map((n) => (
                    <th key={n.id} className="py-2 pr-4 font-semibold">
                      {n.title}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <tr className="border-b align-top">
                  <td className="py-2 pr-4 text-fg-muted">Changes</td>
                  {latest.facts.map((f) => (
                    <td key={f.nodeId} className="py-2 pr-4 font-mono text-xs">
                      {f.files.length} files <span className="text-success">+{f.additions}</span>{" "}
                      <span className="text-danger">−{f.deletions}</span>
                      {f.overlap.length > 0 && <p className="text-warning">overlaps {f.overlap.join(", ")}</p>}
                      {f.testStatus && <p>tests {f.testStatus}</p>}
                    </td>
                  ))}
                </tr>
                {latest.criteria.map((c) => (
                  <tr key={c.name} className="border-b align-top">
                    <td className="py-2 pr-4 text-fg-muted">{c.name}</td>
                    {columns.map((n) => (
                      <td key={n.id} className="py-2 pr-4">
                        {c.cells.find((cell) => cell.nodeId === n.id)?.assessment ?? "—"}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            {columns.map((n) => (
              <div key={n.id} className="min-w-0 space-y-2">
                <h3 className="font-mono text-xs">{n.branch ?? n.title}</h3>
                <VariantDiff projectId={id} workspaceId={n.workspaceId} />
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  )
}
