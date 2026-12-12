import type { Approval, MemoryProposal, Ticket } from "@agentdesk/contracts"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import {
  Brain,
  Check,
  ChevronDown,
  GitPullRequest,
  Hand,
  Maximize2,
  MessageCircleQuestion,
  MessageSquare,
  PanelRightClose,
  Workflow,
  X
} from "lucide-react"
import type * as React from "react"
import { useMemo, useRef, useState } from "react"
import { HarnessIcon, HARNESS_LABELS, SessionStateBadge } from "@/components/status"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/misc"
import { AgentPanel } from "@/features/session/agent-panel"
import { api } from "@/lib/api"
import { q } from "@/lib/queries"
import { useUi } from "@/lib/store"
import { cn, relativeTime } from "@/lib/utils"
import { lineDiff } from "./line-diff"
import { approvalSummary, greeting, type ReviewItem, reviewItems, withHandled } from "./review-items"

const VISIBLE = 6

const APPROVAL_ICON: Record<Approval["kind"], typeof Hand> = {
  tool: Hand,
  question: MessageCircleQuestion,
  workflow_step: Workflow,
  pull_request: GitPullRequest,
  memory: Brain
}

const ItemIcon = ({ item, className }: { item: ReviewItem; className?: string }) => {
  if (item.kind === "session") return <HarnessIcon harness={item.session.harness} className={className} />
  const Icon = APPROVAL_ICON[item.approval.kind]
  return <Icon className={cn("size-3.5 shrink-0 text-warning", className)} />
}

const itemTicketId = (item: ReviewItem) => (item.kind === "approval" ? item.approval.ticketId : item.session.ticketId)
const itemSessionId = (item: ReviewItem) => (item.kind === "approval" ? (item.approval.sessionId ?? undefined) : item.session.id)

/**
 * The home screen: what is ready for review on the left, a readable card for each item in the
 * middle, and the selected item's conversation docked on the right.
 */
export const TodayView = () => {
  const approvals = useQuery(q.approvals(true))
  const sessions = useQuery(q.sessions(false))
  const tickets = useQuery(q.tickets())
  const projects = useQuery(q.projects())
  const seen = useUi((s) => s.sessionSeen)
  const markRead = useUi((s) => s.markSessionRead)
  const qc = useQueryClient()

  const [handled, setHandled] = useState<ReadonlyMap<string, ReviewItem>>(new Map())
  const [selectedId, setSelectedId] = useState<string>()
  const [expanded, setExpanded] = useState(false)
  const [chat, setChat] = useState<{ ticketId: string; sessionId?: string }>()
  const cards = useRef(new Map<string, HTMLElement>())

  const ticketsById = useMemo(() => new Map((tickets.data ?? []).map((t) => [t.id, t])), [tickets.data])
  const projectName = (ticket?: Ticket) => projects.data?.find((p) => p.id === ticket?.projectId)?.name
  const live = reviewItems(approvals.data ?? [], sessions.data ?? [], seen)
  const rows = withHandled(live, handled)
  const shown = expanded ? rows : rows.slice(0, VISIBLE)
  const working = (sessions.data ?? []).filter((s) => s.state === "starting" || s.state === "running").length
  const chatTicket = chat ? ticketsById.get(chat.ticketId) : undefined

  const markHandled = (item: ReviewItem) => setHandled((prev) => new Map(prev).set(item.id, item))
  const decide = useMutation({
    mutationFn: ({ item, decision }: { item: Extract<ReviewItem, { kind: "approval" }>; decision: "allow" | "deny" }) =>
      api.decide(item.approval.id, decision),
    onSuccess: (_, { item }) => markHandled(item),
    onSettled: () => qc.invalidateQueries({ queryKey: ["approvals"] })
  })
  const dismiss = (item: ReviewItem) => {
    if (item.kind === "session") markRead(item.session.id, item.session.lastEventId)
    markHandled(item)
  }
  const select = (item: ReviewItem) => {
    setSelectedId(item.id)
    cards.current.get(item.id)?.scrollIntoView({ behavior: "smooth", block: "nearest" })
  }
  const openChat = (item: ReviewItem) => {
    setSelectedId(item.id)
    setChat({ ticketId: itemTicketId(item), sessionId: itemSessionId(item) })
  }

  const pending = rows.filter((r) => !r.done).length
  const loading = approvals.isPending || sessions.isPending

  return (
    <div className="flex h-full min-h-0" data-testid="today">
      <section className="flex w-[340px] shrink-0 flex-col overflow-y-auto px-8 pt-20 pb-8 xl:w-[400px]" aria-label="Ready for review">
        <h1 className="text-[28px] leading-tight font-medium tracking-tight">
          {greeting(new Date().getHours())}
          <span className="block text-fg-subtle">Here’s your day</span>
        </h1>
        <p className="mt-4 text-[14px] leading-relaxed text-fg-muted">
          {loading
            ? "Checking on your agents…"
            : pending === 0
              ? `Nothing needs you right now.${working ? ` ${working} ${working === 1 ? "agent is" : "agents are"} still working.` : ""}`
              : `I checked on your agents. ${pending === 1 ? "One thing is" : `${pending} things are`} ready for your review.`}
        </p>
        {loading && <Spinner className="mt-6" />}
        <ul className="mt-6 flex flex-col gap-0.5" data-testid="today-list">
          {shown.map(({ item, done }) => {
            const ticket = ticketsById.get(itemTicketId(item))
            return (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => select(item)}
                  className={cn(
                    "flex w-full items-start gap-3 rounded-xl px-3 py-2.5 text-left text-[13px] leading-snug transition-colors hover:bg-fg/[0.04]",
                    selectedId === item.id && "bg-fg/[0.06] hover:bg-fg/[0.06]"
                  )}
                  data-testid="today-item"
                >
                  {done ? (
                    <span className="mt-px flex size-4 shrink-0 items-center justify-center rounded-full bg-fg/10 text-fg-muted">
                      <Check className="size-2.5" strokeWidth={3} />
                    </span>
                  ) : (
                    <ItemIcon item={item} className="mt-0.5" />
                  )}
                  <span className={cn("min-w-0 flex-1", done && "text-fg-subtle line-through")}>
                    <span className="line-clamp-2">
                      {item.kind === "approval" ? item.approval.title : (ticket?.title ?? "Agent update")}
                    </span>
                    {item.kind === "approval" && ticket && (
                      <span className="mt-0.5 block truncate text-[12px] text-fg-subtle">{ticket.title}</span>
                    )}
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
        {rows.length > VISIBLE && (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="mt-2 ml-3 flex w-fit items-center gap-1 rounded-full border bg-bg-elevated px-2.5 py-1 text-[11px] text-fg-muted shadow-xs hover:text-fg"
          >
            <ChevronDown className={cn("size-3 transition-transform", expanded && "rotate-180")} />
            {expanded ? "Show less" : `Show all ${rows.length}`}
          </button>
        )}
      </section>

      <section className="min-w-0 flex-1 overflow-y-auto px-6 py-6" aria-label="Review cards">
        <div className="mx-auto flex max-w-[560px] flex-col gap-5">
          {rows
            .filter((r) => !r.done)
            .map(({ item }) => (
              <ReviewCard
                key={item.id}
                ref={(el) => {
                  if (el) cards.current.set(item.id, el)
                  else cards.current.delete(item.id)
                }}
                item={item}
                ticket={ticketsById.get(itemTicketId(item))}
                projectName={projectName(ticketsById.get(itemTicketId(item)))}
                selected={selectedId === item.id}
                deciding={decide.isPending}
                onSelect={() => setSelectedId(item.id)}
                onDecide={(decision) => item.kind === "approval" && decide.mutate({ item, decision })}
                onChat={() => openChat(item)}
                onDismiss={() => dismiss(item)}
              />
            ))}
          {decide.error && <p className="text-xs text-danger">{(decide.error as Error).message}</p>}
          {!loading && pending === 0 && (
            <div className="mt-24 text-center text-[13px] text-fg-subtle">
              You’re all caught up.{" "}
              <Link to="/agents" className="text-fg-muted underline-offset-2 hover:underline">
                See all agents
              </Link>
            </div>
          )}
        </div>
      </section>

      {chat && (
        <aside className="flex w-[440px] shrink-0 flex-col border-l bg-bg" aria-label="Conversation" data-testid="today-chat">
          <header className="flex h-11 shrink-0 items-center gap-2 border-b px-3">
            <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{chatTicket?.title ?? "Conversation"}</span>
            {chatTicket && (
              <Link
                to="/issues/$ticketId"
                params={{ ticketId: chatTicket.id }}
                search={{ tab: "agent", session: chat.sessionId }}
                className="flex size-7 items-center justify-center rounded-lg text-fg-muted hover:bg-fg/[0.05] hover:text-fg"
                aria-label="Open full conversation"
                title="Open full conversation"
              >
                <Maximize2 className="size-3.5" />
              </Link>
            )}
            <Button variant="ghost" size="icon" onClick={() => setChat(undefined)} aria-label="Close conversation">
              <PanelRightClose />
            </Button>
          </header>
          <div className="min-h-0 flex-1">
            {chatTicket ? (
              <AgentPanel
                key={chatTicket.id}
                ticket={chatTicket}
                sessionId={chat.sessionId}
                onSelectSession={(sessionId) => setChat({ ticketId: chatTicket.id, sessionId })}
              />
            ) : (
              <div className="flex h-full items-center justify-center">
                <Spinner />
              </div>
            )}
          </div>
        </aside>
      )}
    </div>
  )
}

const ReviewCard = ({
  ref,
  item,
  ticket,
  projectName,
  selected,
  deciding,
  onSelect,
  onDecide,
  onChat,
  onDismiss
}: {
  ref: React.Ref<HTMLElement>
  item: ReviewItem
  ticket?: Ticket
  projectName?: string
  selected: boolean
  deciding: boolean
  onSelect: () => void
  onDecide: (decision: "allow" | "deny") => void
  onChat: () => void
  onDismiss: () => void
}) => {
  const session = item.session
  const memory = item.kind === "approval" && item.approval.kind === "memory" ? (item.approval.details as MemoryProposal) : undefined
  const ask = item.kind === "approval" && !memory ? item.approval.title : undefined
  const title = ticket?.title ?? ask ?? "Agent update"
  // Mock and real harnesses often repeat the request in the summary and preview; show it once.
  const summary = item.kind === "approval" ? approvalSummary(item.approval.details) : undefined
  const preview = item.kind === "session" ? session?.preview || ticket?.description : session?.preview
  const body = preview && preview !== ask && preview !== summary ? preview : undefined
  const showSummary = summary && !ask?.endsWith(summary) ? summary : undefined
  return (
    <article
      ref={ref}
      onClick={onSelect}
      className={cn(
        "scroll-my-6 overflow-hidden rounded-2xl border bg-bg-elevated shadow-[0_1px_2px_rgb(0_0_0/0.03)] transition-shadow",
        selected && "shadow-[0_0_0_3px_color-mix(in_srgb,var(--accent)_18%,transparent),0_8px_24px_-12px_rgb(0_0_0/0.15)]"
      )}
      data-testid="today-card"
    >
      <header className="flex items-start gap-2.5 bg-bg-muted/70 px-4 py-3">
        <ItemIcon item={item} className="mt-0.5" />
        <h2 className="min-w-0 flex-1 text-[14px] leading-snug font-medium">{title}</h2>
      </header>
      <div className="flex items-center gap-2 border-b px-4 py-2 text-[12px] text-fg-muted">
        <span className="min-w-0 flex-1 truncate">
          {[ticket?.identifier, projectName, session && HARNESS_LABELS[session.harness]].filter(Boolean).join(" · ") || "Agent"}
        </span>
        {session && <SessionStateBadge state={session.state} />}
        <time className="shrink-0 text-fg-subtle" title={item.at}>
          {relativeTime(item.at)}
        </time>
      </div>
      <div className="space-y-3 px-4 py-3.5 text-[13px] leading-relaxed">
        {ask && (
          <p className="flex items-center gap-2 font-medium">
            <span className="text-fg-muted">{item.kind === "approval" && item.approval.kind === "question" ? "Asks" : "Wants to"}</span>
            <span
              className={cn("min-w-0 truncate", item.kind === "approval" && item.approval.kind === "tool" && "font-mono text-[12.5px]")}
            >
              {ask}
            </span>
          </p>
        )}
        {memory && <MemoryDiff proposal={memory} />}
        {showSummary && (
          <pre className="max-h-40 overflow-auto rounded-lg border bg-bg-subtle px-3 py-2 font-mono text-[12px] whitespace-pre-wrap">
            {showSummary}
          </pre>
        )}
        {session?.plan && (
          <div className="flex items-center gap-2 text-[12px] text-fg-muted">
            <span className="h-1 w-20 shrink-0 overflow-hidden rounded-full bg-bg-muted">
              <span className="block h-full bg-success" style={{ width: `${(session.plan.done / session.plan.total) * 100}%` }} />
            </span>
            <span className="tabular-nums">
              {session.plan.done}/{session.plan.total}
            </span>
            {session.plan.current && <span className="min-w-0 truncate">{session.plan.current}</span>}
          </div>
        )}
        {body ? (
          <p className="line-clamp-[10] whitespace-pre-wrap text-fg">{body}</p>
        ) : (
          !ask && !memory && <p className="text-fg-subtle">No message yet.</p>
        )}
      </div>
      <footer className="flex items-center gap-1.5 px-4 pt-1 pb-3.5" onClick={(e) => e.stopPropagation()}>
        {item.kind === "approval" && item.approval.kind !== "question" ? (
          <>
            <Button size="sm" disabled={deciding} onClick={() => onDecide("allow")} data-testid="today-approve">
              <Check /> {memory ? "Save to memory" : "Approve"}
            </Button>
            <Button size="sm" variant="secondary" disabled={deciding} onClick={() => onDecide("deny")}>
              <X /> Deny
            </Button>
          </>
        ) : (
          <Button size="sm" variant={item.kind === "approval" ? "default" : "secondary"} onClick={onChat} disabled={!ticket}>
            {item.kind === "approval" ? "Answer" : "Reply"}
          </Button>
        )}
        {item.kind === "approval" && item.approval.kind !== "question" && (
          <IconAction label="Open conversation" onClick={onChat} disabled={!ticket}>
            <MessageSquare />
          </IconAction>
        )}
        {item.kind === "session" && (
          <IconAction label="Mark as done" onClick={onDismiss}>
            <Check />
          </IconAction>
        )}
      </footer>
    </article>
  )
}

const IconAction = ({
  label,
  onClick,
  disabled,
  children
}: {
  label: string
  onClick: () => void
  disabled?: boolean
  children: React.ReactNode
}) => (
  <button
    type="button"
    onClick={onClick}
    disabled={disabled}
    aria-label={label}
    title={label}
    className="flex size-6 items-center justify-center rounded-full border bg-bg-elevated text-fg-muted shadow-xs hover:text-fg disabled:opacity-50 [&_svg]:size-3"
  >
    {children}
  </button>
)

/** What an agent wants to change in the project memory, as a line diff. */
const MemoryDiff = ({ proposal }: { proposal: MemoryProposal }) => (
  <div className="space-y-2">
    <p className="font-medium">
      <span className="text-fg-muted">Proposes</span> an update to the project memory
    </p>
    <pre
      className="max-h-72 overflow-auto rounded-lg border bg-bg-subtle py-2 font-mono text-[12px] leading-relaxed whitespace-pre-wrap"
      data-testid="memory-diff"
    >
      {lineDiff(proposal.previous, proposal.content).map((line, i) => (
        <div
          key={i}
          className={cn(
            "px-3",
            line.kind === "add" && "bg-success/10 text-success",
            line.kind === "del" && "bg-danger/10 text-danger line-through decoration-danger/40"
          )}
        >
          <span className="mr-2 inline-block w-2 text-fg-subtle select-none">
            {line.kind === "add" ? "+" : line.kind === "del" ? "−" : " "}
          </span>
          {line.text || " "}
        </div>
      ))}
    </pre>
  </div>
)
