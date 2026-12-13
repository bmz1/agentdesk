import { afterEach, describe, expect, it } from "@effect/vitest"
import { makeRepo, startTestDaemon } from "./helpers"

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!()
})

describe("harness defaults", () => {
  it("persists independent profiles and a default harness across daemon restarts", async () => {
    const first = await startTestDaemon()
    cleanups.push(first.daemon.stop)
    expect((await first.api.get("/settings/harnesses")).defaultHarness).toBe("claude")
    await first.api.patch("/settings/harnesses", {
      defaultHarness: "mock",
      harnesses: { mock: { model: " demo-model ", permissionMode: "plan", instructions: " Keep concise. " } }
    })
    const value = await first.api.patch("/settings/harnesses", {
      harnesses: { codex: { model: "codex-model", permissionMode: "plan", instructions: "Read only." } }
    })
    expect(value.harnesses.mock).toEqual({ model: "demo-model", permissionMode: "plan", instructions: "Keep concise." })
    expect(value.harnesses.codex.permissionMode).toBe("plan")

    const p = await first.api.post("/projects", { name: "Defaults", repoPath: makeRepo() })
    expect(p).toMatchObject({ defaultHarness: "mock", stewardHarness: null, beadsMode: "auto" })
    const updated = await first.api.patch(`/projects/${p.id}`, { stewardHarness: "codex", stewardModel: "gpt-5-mini", beadsMode: "off" })
    expect(updated).toMatchObject({ stewardHarness: "codex", stewardModel: "gpt-5-mini", beadsMode: "off" })

    await first.daemon.stop()
    cleanups.pop()
    const second = await startTestDaemon({}, first.dataDir)
    cleanups.push(second.daemon.stop)
    expect(await second.api.get("/settings/harnesses")).toEqual(value)
  })

  it("rejects invalid profiles and refuses unrestricted defaults without a sandbox", async () => {
    const { api, daemon } = await startTestDaemon()
    cleanups.push(daemon.stop)
    await expect(api.patch("/settings/harnesses", { defaultHarness: "unknown" })).rejects.toMatchObject({ status: 400 })
    await expect(
      api.patch("/settings/harnesses", { harnesses: { mock: { model: null, permissionMode: "unrestricted", instructions: "" } } })
    ).rejects.toMatchObject({ status: 400 })
    await expect(
      api.patch("/settings/harnesses", { harnesses: { opencode: { model: "missing-provider", permissionMode: "ask", instructions: "" } } })
    ).rejects.toMatchObject({ status: 400 })
    await expect(
      api.patch("/settings/harnesses", { harnesses: { codex: { model: "x".repeat(501), permissionMode: "ask", instructions: "" } } })
    ).rejects.toMatchObject({ status: 400 })
    expect((await api.get("/settings/harnesses")).harnesses.mock.permissionMode).toBe("ask")
  })
})
