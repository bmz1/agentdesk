import { appendFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { makeMockAdapter } from "@agentdesk/harness-core"
import { it, expect } from "vitest"
import { makeRepo, startTestDaemon, waitFor } from "./helpers"

it("acknowledges hooks before work, gates trivial turns, and commits each delta once", async ({ onTestFinished }) => {
  const { daemon, api, dataDir } = await startTestDaemon({
    adapters: [
      makeMockAdapter({ delayMs: 150, stewardResponse: JSON.stringify({ timeline: [{ kind: "session_digested", title: "done" }] }) })
    ]
  })
  onTestFinished(daemon.stop)
  const cwd = makeRepo()
  const { id } = await api.post("/projects", { name: "Demo", repoPath: cwd, defaultHarness: "mock" })
  const base = "/projects/" + id
  const transcriptPath = join(dataDir, "demo.jsonl")
  const hook = (event: string) => api.post("/hooks/ingest", { cwd, harness: "claude", event, externalSessionId: "one", transcriptPath })
  const session = async () => (await api.get(base + "/sessions"))[0]
  const line = JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "é" }] } }) + "\n"
  writeFileSync(transcriptPath, line)
  const start = performance.now()
  const { session: row } = await hook("pre_compact")
  expect(performance.now() - start).toBeLessThan(100)
  expect(row.nodeId).toBeNull()
  await waitFor(async () => (await session()).branch === "main")
  await api.post(base + "/context/compile")
  expect(await api.get(base + "/steward")).toEqual([])
  const node = await api.post(base + "/nodes", { kind: "task", title: "Read" })
  await api.patch(base + "/sessions/" + row.id, { nodeId: node.id })
  appendFileSync(transcriptPath, line)
  await hook("stop")
  await api.post(base + "/context/compile")
  expect(await api.get(base + "/steward")).toEqual([])
  await hook("session_end")
  await hook("session_end")
  await waitFor(async () => (await session()).lastDigestCursor === Buffer.byteLength(line + line))
  expect(await api.post(base + "/steward", { job: "digest" })).toEqual([])
  expect(await api.get(base + "/steward")).toHaveLength(1)
  expect(await session()).toMatchObject({ state: "ended", summary: "done", nodeId: node.id })
})
it.for(["opencode", "codex"])("reads %s tool activity and keeps failed digest cursors retryable", async (harness, { onTestFinished }) => {
  const { daemon, api, dataDir } = await startTestDaemon({ adapters: [makeMockAdapter({ stewardResponse: "invalid" })] })
  onTestFinished(daemon.stop)
  const cwd = makeRepo()
  const { id } = await api.post("/projects", { name: "Demo", repoPath: cwd, defaultHarness: "mock" })
  const transcriptPath = join(dataDir, "demo.jsonl")
  writeFileSync(
    transcriptPath,
    JSON.stringify(
      harness === "codex"
        ? { type: "response_item", payload: { type: "function_call", name: "read" } }
        : { role: "assistant", parts: [{ type: "tool", tool: "read" }] }
    ) + "\n"
  )
  await api.post("/hooks/ingest", { cwd, harness, transcriptPath, event: "session_start", externalSessionId: "sample" })
  await expect(api.post("/projects/" + id + "/steward", { job: "digest" })).rejects.toMatchObject({ status: 400 })
  expect((await api.get("/projects/" + id + "/sessions"))[0].lastDigestCursor).toBe(0)
})
