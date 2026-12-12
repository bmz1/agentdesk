import type { AgentSession, Approval } from "@agentdesk/contracts"
import { describe, expect, it } from "vitest"
import { approvalSummary, greeting, reviewItems, withHandled } from "../src/renderer/features/today/review-items"

const session = (id: string, state: AgentSession["state"], lastEventId: number, updatedAt: string) =>
  ({ id, state, lastEventId, updatedAt }) as AgentSession
const approval = (id: string, sessionId: string | null, createdAt: string) => ({ id, sessionId, createdAt }) as Approval

describe("Today review items", () => {
  const sessions = [
    session("blocked", "waiting_for_approval", 4, "2026-12-12T10:00:00Z"),
    session("old", "idle", 2, "2026-12-12T08:00:00Z"),
    session("new", "completed", 7, "2026-12-12T11:00:00Z"),
    session("running", "running", 9, "2026-12-12T11:30:00Z"),
    session("read", "idle", 3, "2026-12-12T09:00:00Z")
  ]

  it("lists approvals oldest first, then unread updates newest first, without duplicating a blocked session", () => {
    const items = reviewItems([approval("a2", null, "2026-12-12T10:30:00Z"), approval("a1", "blocked", "2026-12-12T10:00:00Z")], sessions, {
      read: 3
    })
    expect(items.map((i) => i.id)).toEqual(["approval:a1", "approval:a2", "session:new", "session:old"])
    expect(items[0]).toMatchObject({ kind: "approval", session: { id: "blocked" } })
  })

  it("keeps a session waiting for approval even when read, and drops it once its approval covers it", () => {
    expect(reviewItems([], sessions, { blocked: 4, old: 2, new: 7, read: 3 }).map((i) => i.id)).toEqual(["session:blocked"])
  })

  it("keeps handled items in place as done instead of dropping them", () => {
    const live = reviewItems([], sessions, { read: 3 })
    const old = live.find((i) => i.id === "session:old")!
    const remaining = live.filter((i) => i !== old)
    expect(withHandled(remaining, new Map([[old.id, old]])).map((r) => [r.item.id, r.done])).toEqual([
      ["session:old", true],
      ["session:new", false],
      ["session:blocked", false]
    ])
  })

  it("greets by time of day and summarizes approval payloads", () => {
    expect([greeting(3), greeting(9), greeting(14), greeting(20)]).toEqual([
      "Good evening",
      "Good morning",
      "Good afternoon",
      "Good evening"
    ])
    expect(approvalSummary({ input: { command: "pnpm test" } })).toBe("pnpm test")
    expect(approvalSummary({ question: "Ship it?" })).toBe("Ship it?")
    expect(approvalSummary({ other: 1 })).toBeUndefined()
  })
})

describe("memory proposal diff", () => {
  it("marks removed, added and kept lines in order", async () => {
    const { lineDiff } = await import("../src/renderer/features/today/line-diff")
    expect(lineDiff("a\nb\nc", "a\nc\nd")).toEqual([
      { kind: "same", text: "a" },
      { kind: "del", text: "b" },
      { kind: "same", text: "c" },
      { kind: "add", text: "d" }
    ])
    expect(lineDiff("", "new")).toEqual([{ kind: "add", text: "new" }])
  })
})
