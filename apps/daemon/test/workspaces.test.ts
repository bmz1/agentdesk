import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { mkdtempSync } from "node:fs"
import { afterEach, describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { Projects } from "../src/services/projects"
import { Workspaces } from "../src/services/workspaces"
import { makeRepo, startTestDaemon } from "./helpers"

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!()
})

describe("worktrees & static companion serving", () => {
  it("allocates node worktrees, enforces writer locks, diffs changes, and cleans up safely", async () => {
    const { daemon, api } = await startTestDaemon()
    cleanups.push(daemon.stop)
    const p = await api.post("/projects", { name: "WT", repoPath: makeRepo(), defaultHarness: "mock" })

    const ws = await daemon.runtime.runPromise(
      Effect.gen(function* () {
        const project = yield* Projects.use((s) => s.get(p.id))
        const w = yield* Workspaces.use((s) => s.forNode({ project, nodeId: "node-1", slug: "variant-a" }))
        yield* Workspaces.use((s) => s.lock(w.id, "holder-1"))
        return w
      })
    )

    expect(ws.branch).toMatch(/^agentdesk\/wt-variant-a-/)
    expect(await api.get(`/projects/${p.id}/workspaces`)).toHaveLength(1)
    // Cleanup refused while locked.
    await expect(api.post(`/workspaces/${ws.id}/cleanup`)).rejects.toMatchObject({ status: 409 })

    await daemon.runtime.runPromise(Workspaces.use((s) => s.unlock(ws.id, "holder-1")))
    // Reuses active workspace for the same node.
    const reused = await daemon.runtime.runPromise(
      Effect.gen(function* () {
        const project = yield* Projects.use((s) => s.get(p.id))
        return yield* Workspaces.use((s) => s.forNode({ project, nodeId: "node-1", slug: "variant-a" }))
      })
    )
    expect(reused.id).toBe(ws.id)

    writeFileSync(join(ws.path, "dirty.txt"), "uncommitted\n")
    const diff = await api.get(`/workspaces/${ws.id}/diff`)
    expect(diff.branch).toBe(ws.branch)
    await expect(api.post(`/workspaces/${ws.id}/cleanup`)).rejects.toMatchObject({ status: 409 })

    const removed = await api.post(`/workspaces/${ws.id}/cleanup?force=1`)
    expect(removed.cleanupState).toBe("removed")
    expect(existsSync(ws.path)).toBe(false)
  })

  it("serves built web assets on / without requiring a bearer token while keeping API routes protected", async () => {
    const webDir = mkdtempSync(join(tmpdir(), "agentdesk-web-"))
    mkdirSync(join(webDir, "assets"), { recursive: true })
    writeFileSync(join(webDir, "index.html"), "<!doctype html><title>AgentDesk</title>")
    writeFileSync(join(webDir, "assets/app.js"), "console.log('ok')")

    const { daemon } = await startTestDaemon({ config: { webDistDir: webDir } })
    cleanups.push(daemon.stop)

    const root = await fetch(`${daemon.url}/`)
    expect(root.status).toBe(200)
    expect(await root.text()).toContain("AgentDesk")

    const asset = await fetch(`${daemon.url}/assets/app.js`)
    expect(asset.status).toBe(200)
    expect(await asset.text()).toContain("console.log")

    const api = await fetch(`${daemon.url}/projects`)
    expect(api.status).toBe(401)
  })
})
