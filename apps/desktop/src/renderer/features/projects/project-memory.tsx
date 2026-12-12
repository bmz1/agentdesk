import type { MemoryProposal } from "@agentdesk/contracts"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { Brain, Pencil } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/input"
import { Spinner } from "@/components/ui/misc"
import { Markdown } from "@/features/session/markdown"
import { api } from "@/lib/api"
import { q, qk } from "@/lib/queries"
import { relativeTime } from "@/lib/utils"

/**
 * The project's shared memory: what every agent in the project is told up front. You edit it
 * here; agents propose changes, which wait on Today for your approval.
 */
export const ProjectMemory = ({ projectId }: { projectId: string }) => {
  const qc = useQueryClient()
  const memory = useQuery(q.memory(projectId))
  const approvals = useQuery(q.approvals(true))
  const [draft, setDraft] = useState<string>()
  const save = useMutation({
    mutationFn: (content: string) => api.saveMemory(projectId, content),
    onSuccess: (m) => {
      qc.setQueryData(qk.memory(projectId), m)
      setDraft(undefined)
    },
    onError: (e: Error) => toast.error("Couldn't save the memory", { description: e.message })
  })
  const pending = (approvals.data ?? []).filter(
    (a) => a.kind === "memory" && (a.details as MemoryProposal | null)?.projectId === projectId
  ).length
  const content = memory.data?.content ?? ""
  const by = memory.data?.updatedBy

  return (
    <section className="rounded-2xl border bg-bg-elevated shadow-[0_1px_2px_rgb(0_0_0/0.03)]" data-testid="project-memory">
      <header className="flex items-center gap-2 border-b px-4 py-2.5">
        <Brain className="size-4 text-fg-muted" />
        <h2 className="flex-1 text-[13px] font-medium">Memory</h2>
        {draft === undefined && (
          <Button size="xs" variant="ghost" onClick={() => setDraft(content)} data-testid="memory-edit">
            <Pencil /> Edit
          </Button>
        )}
      </header>
      <div className="px-4 py-3 text-[13px] leading-relaxed">
        {memory.isPending ? (
          <Spinner />
        ) : draft !== undefined ? (
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault()
              save.mutate(draft)
            }}
          >
            <Textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              rows={12}
              autoFocus
              className="font-mono text-[12px]"
              placeholder={"- Decisions, conventions and gotchas every agent should know\n- One fact per line"}
              data-testid="memory-input"
            />
            <div className="flex justify-end gap-1.5">
              <Button type="button" size="sm" variant="secondary" onClick={() => setDraft(undefined)}>
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={save.isPending} data-testid="memory-save">
                Save
              </Button>
            </div>
          </form>
        ) : content ? (
          <Markdown text={content} className="prose-chat" />
        ) : (
          <p className="text-fg-subtle">
            Nothing yet. Agents propose what they learn here, or add the decisions and conventions every agent should know.
          </p>
        )}
      </div>
      <footer className="flex items-center gap-2 border-t px-4 py-2 text-[11px] text-fg-subtle">
        <span className="flex-1">
          {memory.data?.updatedAt
            ? `${by === "user" ? "Edited by you" : "From an agent's proposal"} · ${relativeTime(memory.data.updatedAt)}`
            : "Shared with every agent in this project"}
        </span>
        {pending > 0 && (
          <Link to="/today" className="font-medium text-accent hover:underline" data-testid="memory-pending">
            {pending === 1 ? "1 proposal to review" : `${pending} proposals to review`}
          </Link>
        )}
      </footer>
    </section>
  )
}
