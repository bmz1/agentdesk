import type { BoardStatus, Ticket } from "@agentdesk/contracts"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { Bot, ChevronLeft, Columns2, FileDiff, FolderTree, GitBranch, GitBranchPlus, Info, KanbanSquare, MessagesSquare, Pin, PinOff } from "lucide-react"
import { toast } from "sonner"
import { BOARD_COLUMNS, RunStatusBadge, SourceBadge } from "@/components/status"
import { Button } from "@/components/ui/button"
import { Select } from "@/components/ui/input"
import { EmptyState, Spinner, Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/misc"
import { api } from "@/lib/api"
import { shortcutHint, useShortcut } from "@/lib/keymap"
import { q, qk } from "@/lib/queries"
import { useUi } from "@/lib/store"
import { ReviewChanges } from "../diff/review-changes"
import { FileBrowser } from "../files/file-browser"
import { AgentPanel } from "../session/agent-panel"
import { AgentWorkspace } from "../session/agent-workspace"
import { WorkflowTab } from "../workflow/workflow-tab"
import { Overview } from "./overview"

export type TicketTab = "overview" | "agent" | "workflow" | "changes" | "files"

export const TicketDetail = ({
  ticketId,
  tab,
  sessionId,
  onTab,
  onSession
}: {
  ticketId: string
  tab: TicketTab
  sessionId?: string
  onTab: (t: TicketTab) => void
  onSession: (id: string | undefined) => void
}) => {
  const ticket = useQuery(q.ticket(ticketId))
  const workspace = useQuery(q.ticketWorkspace(ticketId))
  const layout = useUi((s) => s.ticketLayouts[ticketId])
  const setLayout = useUi((s) => s.setTicketLayout)
  const qc = useQueryClient()
  const update = useMutation({
    mutationFn: (b: Parameters<typeof api.updateTicket>[1]) => api.updateTicket(ticketId, b),
    onMutate: async (b) => {
      await qc.cancelQueries({ queryKey: qk.ticket(ticketId) })
      const prev = qc.getQueryData<Ticket>(qk.ticket(ticketId))
      if (prev) qc.setQueryData(qk.ticket(ticketId), { ...prev, ...b })
      return { prev }
    },
    onError: (e, _b, ctx) => {
      if (ctx?.prev) qc.setQueryData(qk.ticket(ticketId), ctx.prev)
      toast.error("Couldn't update ticket", { description: e.message })
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["tickets"] })
  })

  const split = !!layout?.split
  const toggleSplit = () => {
    const next = !split
    setLayout(ticketId, { split: next, width: layout?.width ?? 50 })
    if (next && tab !== "agent") onTab("agent")
  }
  useShortcut("toggleSplit", toggleSplit, !!ticket.data)

  if (ticket.isLoading) {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner />
      </div>
    )
  }
  if (!ticket.data) return <EmptyState title="Ticket not found" />
  const t = ticket.data
  const showWorkflowTab = t.tracked || !!t.latestRun || tab === "workflow"
  const handleTabChange = (next: TicketTab) => {
    // Clicking Changes directly exits split mode so Agent and Changes never show identical panes.
    if (next === "changes" && split) setLayout(ticketId, { split: false, width: layout?.width ?? 50 })
    onTab(next)
  }

  return (
    <div className="flex h-full min-w-0 flex-col">
      <header className="flex items-center gap-2 border-b px-4 py-2">
        <Link to={t.tracked ? "/issues" : "/agents"} className="rounded p-1 text-fg-muted hover:bg-bg-muted">
          <ChevronLeft className="size-4" />
        </Link>
        <span className="font-mono text-xs text-fg-muted">{t.identifier}</span>
        <SourceBadge ticket={t} />
        {t.latestRun && <RunStatusBadge status={t.latestRun.status} />}
        <h1 className="min-w-0 flex-1 truncate text-sm font-semibold" data-testid="ticket-heading">
          {t.title}
        </h1>
        <Button
          size="sm"
          variant={split ? "secondary" : "ghost"}
          aria-pressed={split}
          title={`Toggle Chat + changes (${shortcutHint("toggleSplit")})`}
          onClick={toggleSplit}
          data-testid="toggle-agent-split"
        >
          <Columns2 /> Chat + changes
        </Button>
        {workspace.data?.cleanupState === "active" && <WorkspaceIndicator branch={workspace.data.branch} />}
        {t.tracked ? (
          <Select
            value={t.status}
            onChange={(e) => update.mutate({ status: e.target.value as BoardStatus })}
            title="Local board status (never written back to the source)"
            data-testid="ticket-status"
          >
            {BOARD_COLUMNS.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </Select>
        ) : (
          <>
            <span className="inline-flex items-center gap-1 rounded bg-bg-muted px-1.5 py-0.5 text-[11px] text-fg-muted" title="Threads stay off the board">
              <MessagesSquare className="size-3" /> Thread
            </span>
            <Button size="sm" variant="ghost" onClick={() => update.mutate({ tracked: true })} title="Put this thread on the board as a ticket" data-testid="track-thread">
              <KanbanSquare /> Track on board
            </Button>
          </>
        )}
        <Button variant="ghost" size="icon" onClick={() => update.mutate({ pinned: !t.pinned })} title={t.pinned ? "Unpin" : "Pin to Issues"}>
          {t.pinned ? <PinOff /> : <Pin />}
        </Button>
      </header>
      <Tabs value={tab} onValueChange={(v) => handleTabChange(v as TicketTab)} className="flex min-h-0 flex-1 flex-col">
        <TabsList>
          <TabsTrigger value="overview">
            <Info /> Overview
          </TabsTrigger>
          <TabsTrigger value="agent" data-testid="tab-agent">
            <Bot /> Agent
            {t.latestRun?.needsInput && <span className="size-1.5 rounded-full bg-warning" />}
          </TabsTrigger>
          {showWorkflowTab && (
            <TabsTrigger value="workflow" data-testid="tab-workflow">
              <GitBranchPlus /> Workflow
            </TabsTrigger>
          )}
          <TabsTrigger value="changes" data-testid="tab-changes">
            <FileDiff /> Changes
          </TabsTrigger>
          <TabsTrigger value="files" data-testid="tab-files">
            <FolderTree /> Files
          </TabsTrigger>
        </TabsList>
        <TabsContent value="overview" className="min-h-0 flex-1 overflow-y-auto">
          <Overview ticket={t} onUpdate={(b) => update.mutate(b)} onTab={handleTabChange} />
        </TabsContent>
        <TabsContent value="agent" className="min-h-0 flex-1">
          {split ? <AgentWorkspace key={t.id} ticket={t} sessionId={sessionId} onSelectSession={onSession} /> :
            <AgentPanel key={t.id} ticket={t} sessionId={sessionId} onSelectSession={onSession} />}
        </TabsContent>
        <TabsContent value="workflow" className="min-h-0 flex-1 overflow-y-auto">
          <WorkflowTab ticket={t} />
        </TabsContent>
        <TabsContent value="changes" className="min-h-0 flex-1 overflow-y-auto">
          <ReviewChanges ticket={t} onSelectSession={onSession} />
        </TabsContent>
        <TabsContent value="files" className="min-h-0 flex-1">
          <FileBrowser ticketId={t.id} onShowChanges={() => handleTabChange("changes")} />
        </TabsContent>
      </Tabs>
    </div>
  )
}

/** The branch of the agent's worktree. */
const WorkspaceIndicator = ({ branch }: { branch: string }) => (
  <span className="inline-flex max-w-48 items-center gap-1 rounded bg-bg-muted px-1.5 py-0.5 text-[11px] text-fg-muted" title={`Agent's worktree: ${branch}`} data-testid="worktree-branch">
    <GitBranch className="size-3 shrink-0" /> <span className="truncate font-mono">{branch}</span>
  </span>
)
