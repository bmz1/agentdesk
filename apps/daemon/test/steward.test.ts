import { join } from "node:path"
import { writeFileSync, readFileSync } from "node:fs"
import { makeAntigravityAdapter } from "../src/services/antigravity"
import { makeMockAdapter, type HarnessAdapter } from "@agentdesk/harness-core"
import { Effect } from "effect"
import { it, expect } from "vitest"
import { makeRepo, startTestDaemon } from "./helpers"

it("serializes read-only jobs and applies validated patches atomically", async ({ onTestFinished }) => {
  const item = { title: "Fact", finding: "result", citations: [{ kind: "file", ref: "README.md" }] }
  const patches = [
    { briefOps: [{ op: "add", text: "bad" }], upsertResearch: [{ ...item, citations: [] }] },
    {
      briefOps: [{ op: "add", text: "rollback" }],
      upsertNodes: [{ kind: "task", title: "Oops" }],
      addEdges: [{ fromNodeId: "missing", toNodeId: "no", relation: "blocks" }]
    },
    { briefOps: [{ op: "add", text: "new" }], upsertNodes: [{ kind: "task", title: "Good" }], upsertResearch: [item] },
    { upsertResearch: [item] }
  ]
  let active = 0,
    peak = 0
  const modes: string[] = []
  const adapter: HarnessAdapter = {
    ...makeMockAdapter(),
    start: (input) =>
      Effect.gen(function* () {
        peak = Math.max(peak, ++active)
        modes.push(input.policy.permissionMode)
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            active--
          })
        )
        return yield* makeMockAdapter({ stewardResponse: JSON.stringify(patches.shift()), delayMs: 30 }).start(input)
      })
  }
  const { daemon, api } = await startTestDaemon({ adapters: [adapter] })
  onTestFinished(daemon.stop)
  const { id } = await api.post("/projects", { name: "Demo", repoPath: makeRepo(), defaultHarness: "mock" })
  const base = "/projects/" + id
  const job = () => api.post(base + "/steward", { job: "reconcile" })
  await expect(job()).rejects.toMatchObject({ status: 400 })
  await expect(job()).rejects.toMatchObject({ status: 404 })
  expect((await api.get(base)).brief).toBe("")
  expect(await api.get(base + "/nodes")).toEqual([])
  await Promise.all([job(), job()])
  expect(peak).toBe(1)
  expect(modes).toEqual(["plan", "plan", "plan", "plan"])
  expect((await api.get(base + "/context")).content).toContain("Good")
  expect(await api.get(base + "/research")).toHaveLength(1)
  expect((await api.get(base + "/steward")).map((r: { status: string }) => r.status)).toEqual([
    "completed",
    "completed",
    "failed",
    "failed"
  ])
})

it("runs agy with stdin, scoped permissions and plan mode", async ({ onTestFinished }) => {
  const cwd = makeRepo()
  const binary = join(cwd, "fake-agy")
  writeFileSync(
    binary,
    `#!/bin/sh
printf '%s\\n' "$@" > args
cat > prompt
echo '{"briefOps":[{"op":"add","text":"From Antigravity"}]}'
`,
    { mode: 0o755 }
  )
  const { daemon, api } = await startTestDaemon({ adapters: [makeAntigravityAdapter(binary)] })
  onTestFinished(daemon.stop)
  const { id } = await api.post("/projects", { name: "Demo", repoPath: cwd, stewardHarness: "antigravity" })
  await api.post("/projects/" + id + "/steward", { job: "reconcile" })
  const args = readFileSync(join(cwd, "args"), "utf8").split("\n")
  expect(args[args.indexOf("--mode") + 1]).toBe("plan")
  expect(JSON.parse(args[args.indexOf("--settings") + 1]!).permissions.deny).toContain("write_file(*)")
  expect(readFileSync(join(cwd, "prompt"), "utf8")).toContain("reconcile")
  expect((await api.get("/projects/" + id)).brief).toBe("From Antigravity")
})

it("reports the most recent test result separately from Steward success", async ({ onTestFinished }) => {
  const { daemon, api } = await startTestDaemon()
  onTestFinished(daemon.stop)
  const { id } = await api.post("/projects", { name: "Demo", repoPath: makeRepo(), defaultHarness: "mock", testCommand: "exit 1" })
  const url = "/projects/" + id + "/steward"
  await api.post(url, { job: "reconcile" })
  expect((await api.get(url))[0]).toMatchObject({ status: "completed", testStatus: "failed" })
})
