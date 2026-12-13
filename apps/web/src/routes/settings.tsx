import { useQuery } from "@tanstack/react-query"
import { createFileRoute } from "@tanstack/react-router"
import { Badge } from "@/components/ui/badge"
import { q } from "@/lib/queries"

export const Route = createFileRoute("/settings")({
  component: SettingsPage
})

function SettingsPage() {
  const { data: harnesses = [], isLoading } = useQuery(q.harnesses())
  const { data: info } = useQuery(q.info())

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-base font-semibold">Detected Harnesses</h1>
        <p className="text-xs text-fg-muted">
          Harnesses installed locally and available to power the headless Steward agent and extension hooks.
        </p>
      </div>

      {isLoading ? (
        <p className="text-xs text-fg-muted">Detecting installed harnesses…</p>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {harnesses.map((h) => (
            <div key={h.id} className="flex items-center justify-between rounded-xl border border-border bg-bg p-4">
              <div className="space-y-0.5">
                <div className="text-sm font-medium capitalize">{h.id}</div>
                <div className="text-xs text-fg-muted">{h.version ?? h.detail ?? (h.installed ? "Installed" : "Not found")}</div>
              </div>
              <Badge tone={h.installed ? "success" : "outline"}>{h.installed ? "Ready" : "Unavailable"}</Badge>
            </div>
          ))}
        </div>
      )}

      {info && (
        <div className="rounded-xl border border-border bg-bg p-4 text-xs text-fg-muted">
          Daemon v{info.version} · PID {info.pid} · Data dir <code className="font-mono">{info.dataDir}</code>
        </div>
      )}
    </div>
  )
}
