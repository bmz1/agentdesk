import { execSync } from "node:child_process"
import { existsSync } from "node:fs"
import { join } from "node:path"
import type { Project } from "@agentdesk/contracts"
import { afterEach, describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { MAX_MEMORY_CHARS, projectInstructions } from "../src/services/memory"
import { projectPolicy } from "../src/services/sessions"
import { makeRepo, startTestDaemon, waitFor } from "./helpers"

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!()
})

describe("project instructions", () => {
  it("give every agent the project goal and memory, after the harness' own instructions", () => {
    const context = projectInstructions({ name: "Checkout", brief: "Ship one-click checkout" }, "- Payments go through the gateway service")
    expect(context).toContain("# Project: Checkout")
    expect(context).toContain("## Goal\nShip one-click checkout")
    expect(context).toContain("- Payments go through the gateway service")
    expect(context).toContain(".agentdesk/memory.md")
    expect(projectInstructions({ name: "Empty", brief: "" }, "")).toContain("(empty)")

    const project = { permissionMode: "ask", inheritHarnessPermissions: false } as Project
    const policy = Effect.runSync(
      projectPolicy(project, undefined, null, { model: null, permissionMode: "ask", instructions: "Be terse." }, null, null, context)
    )
    expect(policy.appendSystemPrompt).toBe(`Be terse.\n\n${context}`)
  })
})

describe("project memory", () => {
  it("turns an agent's proposal into an approval and applies it only when approved", async () => {
    const { daemon, api } = await startTestDaemon()
    cleanups.push(daemon.stop)
    const repo = makeRepo()
    const project = await api.post("/projects", { name: "Memory Demo", repoPath: repo, defaultHarness: "mock", brief: "Learn things" })
    expect(project).toMatchObject({ brief: "Learn things", status: "active" })
    expect(await api.get(`/projects/${project.id}/memory`)).toEqual({
      projectId: project.id,
      content: "",
      updatedBy: null,
      updatedAt: null
    })

    await api.put(`/projects/${project.id}/memory`, { content: "  - Uses pnpm  " })
    expect(await api.get(`/projects/${project.id}/memory`)).toMatchObject({ content: "- Uses pnpm", updatedBy: "user" })

    const ticket = await api.post("/tickets", { projectId: project.id, title: "Explore", tracked: false })
    const session = await api.post(`/tickets/${ticket.id}/sessions`, {
      prompt: "look around [noop] [remember:- Uses pnpm\n- Tests run with vitest]"
    })
    const approval = await waitFor(async () => (await api.get("/approvals?pending=1")).find((a: any) => a.kind === "memory"))
    expect(approval).toMatchObject({
      ticketId: ticket.id,
      title: "Update Memory Demo memory",
      details: { projectId: project.id, sessionId: session.id, previous: "- Uses pnpm", content: "- Uses pnpm\n- Tests run with vitest" }
    })
    // The proposal file is consumed and never shows up as a change in the worktree.
    expect(existsSync(join(session.cwd, ".agentdesk", "memory.md"))).toBe(false)
    expect(execSync("git status --porcelain", { cwd: session.cwd }).toString()).toBe("")

    await api.post(`/approvals/${approval.id}/decision`, { decision: "allow" })
    expect(await api.get(`/projects/${project.id}/memory`)).toMatchObject({
      content: "- Uses pnpm\n- Tests run with vitest",
      updatedBy: `agent:${session.id}`
    })
    expect((await api.get("/approvals?pending=1")).filter((a: any) => a.kind === "memory")).toEqual([])
  })

  it("supersedes older proposals, refuses stale ones and enforces the size limit", async () => {
    const { daemon, api } = await startTestDaemon()
    cleanups.push(daemon.stop)
    const project = await api.post("/projects", { name: "Stale", repoPath: makeRepo(), defaultHarness: "mock" })
    const ticket = await api.post("/tickets", { projectId: project.id, title: "Explore", tracked: false })
    const session = await api.post(`/tickets/${ticket.id}/sessions`, { prompt: "first [noop] [remember:one]" })
    const first = await waitFor(async () => (await api.get("/approvals?pending=1")).find((a: any) => a.kind === "memory"))
    await waitFor(async () => (await api.get(`/sessions/${session.id}`)).state === "idle")
    await api.post(`/sessions/${session.id}/prompt`, { text: "second [noop] [remember:two]" })
    const second = await waitFor(async () =>
      (await api.get("/approvals?pending=1")).find((a: any) => a.kind === "memory" && a.id !== first.id)
    )
    expect((await api.get("/approvals")).find((a: any) => a.id === first.id)).toMatchObject({ decision: "deny", actor: "system" })

    // The user edited the memory meanwhile: approving would overwrite it.
    await api.put(`/projects/${project.id}/memory`, { content: "edited by hand" })
    await expect(api.post(`/approvals/${second.id}/decision`, { decision: "allow" })).rejects.toMatchObject({ status: 409 })
    await api.post(`/approvals/${second.id}/decision`, { decision: "deny" })
    expect(await api.get(`/projects/${project.id}/memory`)).toMatchObject({ content: "edited by hand" })

    await expect(api.put(`/projects/${project.id}/memory`, { content: "x".repeat(MAX_MEMORY_CHARS + 1) })).rejects.toMatchObject({
      status: 400
    })
  })
})
