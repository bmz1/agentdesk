import { useEffect } from "react"
import { useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { shortcutHint } from "@/lib/keymap"
import {
  Bot,
  ChevronDown,
  ChevronsLeft,
  FolderGit2,
  Inbox,
  LayoutGrid,
  Plus,
  Search,
  Settings,
  Workflow
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Kbd, Tooltip } from "@/components/ui/misc"
import { notificationCount } from "@/lib/agent-state"
import { bridge } from "@/lib/connection"
import { q } from "@/lib/queries"
import { useUi } from "@/lib/store"
import { cn } from "@/lib/utils"
import { ProjectThreads, useProjectThreads } from "./project-threads"
import { UsageLimits } from "./usage-limits"

const isMac = window.agentdesk?.platform === "darwin"

const navItem =
  "flex h-7 items-center gap-2 rounded-md px-2 text-[13px] text-fg-muted hover:bg-bg-muted hover:text-fg [&_svg]:size-3.5 [&_svg]:shrink-0"
const active = { className: "bg-bg-muted !text-fg font-medium" }

export const Sidebar = () => {
  const collapsed = useUi((s) => s.sidebarCollapsed)
  const toggle = useUi((s) => s.toggleSidebar)
  const openCreate = useUi((s) => s.openCreateTicket)
  const setCommandOpen = useUi((s) => s.setCommandOpen)
  const projects = useQuery(q.projects())
  const pending = useQuery(q.approvals(true))
  const activeSessions = useQuery(q.sessions(true))
  const connected = useUi((s) => s.daemonConnected)
  const info = useQuery(q.info())
  const threads = useProjectThreads()
  const seen = useUi((s) => s.sessionSeen)
  const inboxSessions = [...threads.values()].flat().map((t) => t.session)
  const inboxCount = notificationCount(inboxSessions, pending.data ?? [], seen)
  useEffect(() => {
    if (pending.isPending) return
    void bridge()?.updateNotificationState?.(inboxCount, seen).catch(() => {})
  }, [inboxCount, seen, pending.isPending])
  const collapsedProjects = useUi((s) => s.collapsedProjects)
  const toggleProject = useUi((s) => s.toggleProject)

  if (collapsed) {
    const activeCount = activeSessions.data?.length ?? 0
    return (
      <aside className="flex w-12 shrink-0 flex-col items-center gap-1 border-r bg-bg-subtle pb-2 pt-10">
        <Tooltip content={`Expand sidebar (${shortcutHint("toggleSidebar")})`}>
          <Button variant="ghost" size="icon" onClick={toggle} aria-label="Expand sidebar">
            <ChevronsLeft className="rotate-180" />
          </Button>
        </Tooltip>
        <Tooltip content={`Search (${shortcutHint("palette")})`}>
          <Button variant="ghost" size="icon" onClick={() => setCommandOpen(true)} aria-label="Search">
            <Search />
          </Button>
        </Tooltip>
        <Tooltip content={`New thread (${shortcutHint("newThread")})`}>
          <Button variant="ghost" size="icon" onClick={() => openCreate(undefined, "thread")} aria-label={`New thread (${shortcutHint("newThread")})`} data-testid="new-ticket">
            <Plus />
          </Button>
        </Tooltip>
        <div className="my-1 h-px w-6 bg-border" />
        <Tooltip content={`Inbox (${shortcutHint("goInbox")})`}>
          <Link to="/inbox" className={cn(navItem, "relative w-8 justify-center px-0")} activeProps={active} aria-label="Inbox">
            <Inbox />
            {inboxCount > 0 && <span className="absolute right-1 top-1 size-1.5 rounded-full bg-warning" />}
          </Link>
        </Tooltip>
        <Tooltip content={`Agents (${shortcutHint("goAgents")})`}>
          <Link to="/agents" className={cn(navItem, "relative w-8 justify-center px-0")} activeProps={active} aria-label="Agents">
            <Bot />
            {activeCount > 0 && <span className="absolute right-1 top-1 size-1.5 rounded-full bg-accent" />}
          </Link>
        </Tooltip>
        <Tooltip content={`Issues (${shortcutHint("goIssues")})`}>
          <Link to="/issues" className={cn(navItem, "w-8 justify-center px-0")} activeProps={active} aria-label="Issues">
            <LayoutGrid />
          </Link>
        </Tooltip>
        <Tooltip content={`Workflows (${shortcutHint("goWorkflows")})`}>
          <Link to="/workflows" className={cn(navItem, "w-8 justify-center px-0")} activeProps={active} aria-label="Workflows">
            <Workflow />
          </Link>
        </Tooltip>
        <Tooltip content={`Projects (${shortcutHint("goProjects")})`}>
          <Link to="/projects" className={cn(navItem, "w-8 justify-center px-0")} activeProps={active} aria-label="Projects">
            <FolderGit2 />
          </Link>
        </Tooltip>
        <div className="mt-auto" />
        <Tooltip content={`Settings (${shortcutHint("goSettings")})`}>
          <Link to="/settings" className={cn(navItem, "w-8 justify-center px-0")} activeProps={active} aria-label="Settings">
            <Settings />
          </Link>
        </Tooltip>
      </aside>
    )
  }

  return (
    <aside className="flex w-60 shrink-0 flex-col border-r bg-bg-subtle">
      <div className={cn("drag-region flex h-11 items-center justify-between pr-2", isMac ? "pl-20" : "pl-3")}>
        <span className="no-drag text-[13px] font-semibold tracking-tight">AgentDesk</span>
        <div className="no-drag flex gap-0.5">
          <Button variant="ghost" size="icon" onClick={() => setCommandOpen(true)} aria-label="Search">
            <Search />
          </Button>
          <Button variant="ghost" size="icon" onClick={() => openCreate(undefined, "thread")} aria-label={`New thread (${shortcutHint("newThread")})`} title={`New thread (${shortcutHint("newThread")})`} data-testid="new-ticket">
            <Plus />
          </Button>
        </div>
      </div>
      <nav className="flex flex-1 flex-col gap-0.5 overflow-y-auto px-2 pb-2">
        <Link to="/inbox" className={navItem} activeProps={active}>
          <Inbox /> Inbox
          {inboxCount > 0 && (
            <span className="ml-auto rounded bg-warning/20 px-1.5 text-[11px] font-medium text-warning">{inboxCount}</span>
          )}
        </Link>
        <Link to="/agents" className={navItem} activeProps={active}>
          <Bot /> Agents
          {(activeSessions.data?.length ?? 0) > 0 && (
            <span className="ml-auto rounded bg-accent/20 px-1.5 text-[11px] font-medium text-accent">{activeSessions.data!.length}</span>
          )}
        </Link>
        <Link to="/issues" className={navItem} activeProps={active} activeOptions={{ includeSearch: false }}>
          <LayoutGrid /> Issues
        </Link>

        <div className="mt-4 flex items-center justify-between px-2 pb-1">
          <span className="text-[11px] font-medium text-fg-subtle">Projects</span>
          <Link to="/projects" className="text-fg-subtle hover:text-fg" aria-label="Manage projects">
            <Plus className="size-3.5" />
          </Link>
        </div>
        {(projects.data ?? []).map((p) => {
          const projectThreads = threads.get(p.id) ?? []
          const folded = !!collapsedProjects[p.id]
          return (
            <div key={p.id}>
              <div className="group flex items-center">
                <Link
                  to="/projects/$projectId"
                  params={{ projectId: p.id }}
                  className={cn(navItem, "min-w-0 flex-1")}
                  activeProps={active}
                  data-testid="sidebar-project"
                >
                  <FolderGit2 />
                  <span className="truncate">{p.name}</span>
                  <span className="ml-auto font-mono text-[10px] text-fg-subtle">{p.key}</span>
                </Link>
                <button
                  type="button"
                  onClick={() => openCreate(p.id, "thread")}
                  className="flex size-7 shrink-0 items-center justify-center rounded-md text-fg-subtle hover:bg-bg-muted hover:text-fg"
                  aria-label={`New thread in ${p.name}`}
                  title="New thread / ticket"
                  data-testid="project-new-thread"
                >
                  <Plus className="size-3.5" />
                </button>
                {projectThreads.length > 0 && (
                  <button
                    type="button"
                    onClick={() => toggleProject(p.id)}
                    className="flex size-7 shrink-0 items-center justify-center rounded-md text-fg-subtle hover:bg-bg-muted hover:text-fg"
                    aria-label={folded ? `Show ${p.name} threads` : `Hide ${p.name} threads`}
                    title={folded ? "Show threads" : "Hide threads"}
                  >
                    <ChevronDown className={cn("size-3.5 transition-transform", folded && "-rotate-90")} />
                  </button>
                )}
              </div>
              {!folded && <ProjectThreads threads={projectThreads} />}
            </div>
          )
        })}
        {projects.data?.length === 0 && (
          <Link to="/projects" className="px-2 text-xs text-accent hover:underline">
            Add your first project
          </Link>
        )}

        <div className="mt-4" />
        <Link to="/workflows" className={navItem} activeProps={active}>
          <Workflow /> Workflows
        </Link>
        <Link to="/settings" className={navItem} activeProps={active}>
          <Settings /> Settings
        </Link>
      </nav>
      <div className="border-t px-3 py-2 text-[11px] text-fg-subtle">
        <UsageLimits />
        <div className="flex items-center gap-1.5">
          <span className={cn("size-1.5 rounded-full", connected ? "bg-success" : "bg-danger")} />
          {connected ? "Daemon connected" : "Daemon offline"}
          <span className="ml-auto">
            <Kbd>{shortcutHint("palette")}</Kbd>
          </span>
        </div>
        {info.data && !info.data.persistent && (
          <Tooltip content="The daemon runs as a background process, not a login service. Agent work continues when this window closes, but stops if the daemon is killed, you log out or reboot. Click for setup instructions in Settings → Daemon.">
            <Link to="/settings" search={{ section: "daemon" }} className="mt-1 block text-warning hover:underline">
              Background daemon · not persistent
            </Link>
          </Tooltip>
        )}
      </div>
    </aside>
  )
}
