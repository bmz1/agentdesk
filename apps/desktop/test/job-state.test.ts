import type { Ticket } from "@agentdesk/contracts"
import { describe, expect, it } from "vitest"
import { groupJobs, jobState } from "../src/renderer/lib/job-state"

const job = (status: Ticket["status"], needsInput = false) =>
  ({ status, latestRun: needsInput ? { id: "r", status: "waiting_for_approval", activeStepId: null, needsInput } : null }) as Ticket

describe("job state", () => {
  it("maps stored status to job states and derives 'needs you' from waiting agents and runs", () => {
    expect(jobState(job("todo"))).toBe("queued")
    expect(jobState(job("in_progress"))).toBe("running")
    expect(jobState(job("in_review"))).toBe("needs_review")
    expect(jobState(job("in_progress"), { state: "waiting_for_approval" })).toBe("needs_you")
    expect(jobState(job("in_review", true))).toBe("needs_you")
    // Parked and finished jobs stay where the user put them.
    expect(jobState(job("blocked"), { state: "waiting_for_approval" })).toBe("blocked")
    expect(jobState(job("done", true))).toBe("done")
  })

  it("groups in attention order and sorts by recent activity", () => {
    const item = (id: string, state: any, at: string) => ({ id, state, job: { lastActivityAt: at } })
    const groups = groupJobs([item("a", "running", "1"), item("b", "needs_you", "1"), item("c", "running", "2")])
    expect(groups.map((g) => [g.id, g.items.map((i) => i.id)])).toEqual([
      ["needs_you", ["b"]],
      ["running", ["c", "a"]]
    ])
  })
})
