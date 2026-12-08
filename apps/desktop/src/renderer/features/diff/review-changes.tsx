import type { Ticket } from "@agentdesk/contracts"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { FolderGit2 } from "lucide-react"
import { useEffect, useState } from "react"
import { HARNESS_LABELS } from "@/components/status"
import { Button } from "@/components/ui/button"
import { ConfirmDialog } from "@/components/ui/dialog"
import { Select } from "@/components/ui/input"
import { Spinner } from "@/components/ui/misc"
import { api } from "@/lib/api"
import { q, qk } from "@/lib/queries"
import { reviewPrompt } from "@/lib/review"
import { useUi } from "@/lib/store"
import { DiffViewer } from "./diff-viewer"

export const ReviewChanges = ({ ticket, onSelectSession }: { ticket: Ticket; onSelectSession: (id: string) => void }) => {
  const diff = useQuery({ ...q.ticketDiff(ticket.id), refetchInterval: 5000 })
  const workspace = useQuery(q.ticketWorkspace(ticket.id))
  const sessions = useQuery(q.ticketSessions(ticket.id))
  const project = useQuery(q.project(ticket.projectId))
  const detections = useQuery(q.harnesses())
  const stored = useUi((s) => s.reviewComments[ticket.id])
  const comments = stored ?? []
  const setComments = useUi((s) => s.setReviewComments)
  const [target, setTarget] = useState("")
  const [confirmForce, setConfirmForce] = useState(false)
  const qc = useQueryClient()
  const cleanup = useMutation({
    mutationFn: (force: boolean) => api.cleanupWorkspace(workspace.data!.id, force),
    onSettled: () => qc.invalidateQueries({ queryKey: qk.ticketWorkspace(ticket.id) })
  })
  const available = (sessions.data ?? []).filter((s) => s.state === "idle" || (!s.runId && ["completed", "closed", "failed", "interrupted"].includes(s.state) && s.providerSessionId))
  const hasLiveSession = (sessions.data ?? []).some((s) => ["starting", "running", "idle", "waiting_for_approval"].includes(s.state))
  const installed = (detections.data ?? []).filter((h) => h.installed)
  useEffect(() => {
    if (!target && (available.length || project.data)) setTarget(available[0]?.id ?? `new:${ticket.harness ?? project.data!.defaultHarness}`)
  }, [sessions.data, project.data, ticket.harness, target])
  const unresolved = comments.filter((c) => !c.resolved)
  const send = useMutation({
    mutationFn: async () => {
      const batch = [...unresolved]
      const prompt = reviewPrompt(batch)
      if (!batch.length) throw new Error("Add an unresolved review comment first.")
      if (target.startsWith("new:")) {
        const harness = installed.find((h) => h.id === target.slice(4))?.id
        if (!harness) throw new Error("Choose an installed harness.")
        const session = await api.startSession(ticket.id, { harness, prompt })
        return { sessionId: session.id, batch }
      }
      if (!available.some((s) => s.id === target)) throw new Error("This session cannot receive feedback right now. Choose another destination.")
      await api.prompt(target, prompt)
      return { sessionId: target, batch }
    },
    onSuccess: ({ sessionId, batch }) => {
      const ids = new Set(batch.map((c) => c.id))
      // Read the latest draft so comments added during a request cannot be lost.
      setComments(ticket.id, (useUi.getState().reviewComments[ticket.id] ?? []).map((c) => ids.has(c.id) ? { ...c, sentAt: new Date().toISOString() } : c))
      void qc.invalidateQueries({ queryKey: qk.ticketSessions(ticket.id) })
      void qc.invalidateQueries({ queryKey: ["sessions"] })
      void qc.invalidateQueries({ queryKey: ["tickets"] })
      onSelectSession(sessionId)
    }
  })
  const showFeedbackBox = comments.length > 0 || send.isSuccess || !!send.error
  return (
    <div className="space-y-3 p-4" data-testid="review-changes">
      {workspace.data && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
          <FolderGit2 className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate font-mono" title={workspace.data.path}>{workspace.data.path}</span>
          <Button size="sm" variant="secondary" onClick={() => cleanup.mutate(false)} disabled={cleanup.isPending}>
            Remove worktree
          </Button>
        </div>
      )}
      {cleanup.error && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-warning">
          <span>{(cleanup.error as Error).message}</span>
          <Button size="sm" variant="danger" onClick={() => setConfirmForce(true)} disabled={cleanup.isPending}>
            Force remove
          </Button>
        </div>
      )}
      {showFeedbackBox ? (
        <section className="space-y-2 rounded-md border bg-bg-subtle p-3">
          <h2 className="text-xs font-medium">Review feedback · {unresolved.length} unresolved</h2>
          <p className="text-[11px] text-fg-muted">Add comments using + beside a diff line. Locations retain the original code if the diff changes.</p>
          {comments.map((c) => <div key={c.id} className="rounded border bg-bg p-2 text-xs">
            <div className="flex items-start gap-2"><span className="min-w-0 flex-1 break-all font-mono text-[11px]">{c.path} · {c.side}:{c.line}</span>
              <button type="button" disabled={send.isPending} className="text-accent" onClick={() => setComments(ticket.id, comments.map((x) => x.id === c.id ? { ...x, resolved: !x.resolved } : x))}>{c.resolved ? "Reopen" : "Resolve"}</button>
              <button type="button" disabled={send.isPending} className="text-fg-subtle hover:text-danger" onClick={() => setComments(ticket.id, comments.filter((x) => x.id !== c.id))}>Delete</button>
            </div>
            <p className={c.resolved ? "mt-1 whitespace-pre-wrap text-fg-subtle line-through" : "mt-1 whitespace-pre-wrap"}>{c.text}</p>
            {c.sentAt && <p className="mt-1 text-[11px] text-fg-subtle">Sent · verify the revision before resolving</p>}
          </div>)}
          <div className="flex flex-wrap items-center gap-2">
            <Select aria-label="Review feedback destination" value={target} onChange={(e) => setTarget(e.target.value)} className="min-w-0 flex-[1_1_12rem]" data-testid="review-target">
              <option value="" disabled>Choose an agent</option>
              {available.map((s) => <option key={s.id} value={s.id}>{HARNESS_LABELS[s.harness]} · {s.id.slice(-6)} · {s.state}</option>)}
              {installed.map((h) => <option key={h.id} value={`new:${h.id}`} disabled={hasLiveSession}>New {HARNESS_LABELS[h.id]} session{hasLiveSession ? " (stop current agent first)" : ""}</option>)}
            </Select>
            <Button size="sm" disabled={!unresolved.length || !target || send.isPending || (target.startsWith("new:") && hasLiveSession)} onClick={() => send.mutate()} data-testid="review-send">{send.isPending && <Spinner />}Send review comments</Button>
          </div>
          {send.error && <p role="alert" className="text-xs text-danger">{send.error.message}</p>}
          {send.isSuccess && <p role="status" className="text-xs text-success">Feedback sent. Comments stay here for verification.</p>}
        </section>
      ) : (
        <p className="text-[11px] text-fg-subtle">Click + beside any diff line to add review feedback and batch it to an agent.</p>
      )}
      {diff.isPending ? <Spinner /> : diff.error ? <p role="alert" className="text-xs text-danger">{diff.error.message}</p> : diff.data && <DiffViewer diff={diff.data} onComment={(anchor, text) => {
        const latest = useUi.getState().reviewComments[ticket.id] ?? []
        setComments(ticket.id, [...latest, { ...anchor, id: crypto.randomUUID(), text, resolved: false }])
      }} />}
      <ConfirmDialog
        open={confirmForce}
        onOpenChange={setConfirmForce}
        title="Discard uncommitted changes?"
        description="Force removing the worktree discards any uncommitted edits on disk. The git branch is kept."
        confirmLabel="Force remove"
        pending={cleanup.isPending}
        onConfirm={() => cleanup.mutate(true)}
      />
    </div>
  )
}
