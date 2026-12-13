import { rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { makeMockAdapter, type HarnessAdapter } from "@agentdesk/harness-core"
import { expect, it } from "vitest"
import { duplicateGroups } from "../src/services/consolidate"
import { parseFileRef } from "../src/services/research"
import { makeRepo, startTestDaemon } from "./helpers"

/** A mock Steward that answers each run with the next queued patch. */
const scripted = (patches: unknown[]): HarnessAdapter => {
  const mock = makeMockAdapter()
  return { ...mock, start: (input) => makeMockAdapter({ stewardResponse: JSON.stringify(patches.shift() ?? {}) }).start(input) }
}

it("parses line, range and anchor citations", () => {
  expect(parseFileRef("src/a.ts")).toEqual({ path: "src/a.ts", start: 0, end: 0 })
  expect(parseFileRef("src/a.ts:12")).toEqual({ path: "src/a.ts", start: 12, end: 12 })
  expect(parseFileRef("src/a.ts:12:4")).toEqual({ path: "src/a.ts", start: 12, end: 12 })
  expect(parseFileRef("src/a.ts:12-20")).toEqual({ path: "src/a.ts", start: 12, end: 20 })
  expect(parseFileRef("src/a.ts#L3-L5")).toEqual({ path: "src/a.ts", start: 3, end: 5 })
})

it("groups near-duplicate findings by word overlap", () => {
  const rows = [
    { id: "a", title: "Retry policy", finding: "Payments retry exactly once on timeout" },
    { id: "b", title: "Retry policy", finding: "Payment calls retry exactly once after a timeout" },
    { id: "c", title: "Auth", finding: "Tokens live in the keychain" }
  ]
  expect(duplicateGroups(rows)).toEqual([["a", "b"]])
})

it("keeps the brief as items the Steward edits one at a time", async ({ onTestFinished }) => {
  const patches: unknown[] = []
  const { daemon, api } = await startTestDaemon({ adapters: [scripted(patches)] })
  onTestFinished(daemon.stop)
  const { id } = await api.post("/projects", {
    name: "Demo",
    repoPath: makeRepo(),
    defaultHarness: "mock",
    brief: "Ship v2\n- Keep v1 API"
  })
  const base = "/projects/" + id
  const [ship, keep] = await api.get(base + "/brief")
  expect([ship.text, keep.text]).toEqual(["Ship v2", "Keep v1 API"])
  expect(ship.ref).toMatch(/^b:[0-9a-f]{6}$/)

  patches.push({
    briefOps: [
      { op: "update", id: ship.ref, text: "Ship v2 by March" },
      { op: "add", text: "Use Postgres 16" },
      { op: "mark", id: keep.ref, verdict: "harmful" },
      { op: "mark", id: keep.ref, verdict: "harmful" }
    ]
  })
  await api.post(base + "/steward", { job: "reconcile" })
  expect((await api.get(base)).brief).toBe("Ship v2 by March\nKeep v1 API\nUse Postgres 16")
  const edited = await api.get(base + "/brief")
  expect(edited[0].id).toBe(ship.id)
  expect(edited[1]).toMatchObject({ id: keep.id, harmful: 2 })
  const record = await api.get(base + "/memory/" + ship.ref)
  expect(record.kind).toBe("brief")
  expect(record.timeline[0].detail).toContain("(was: Ship v2)")
  const context = (await api.get(base + "/context")).content
  expect(context).toContain("Ship v2 by March [" + ship.ref + "]")

  // A whole-text edit from a person keeps unchanged items and their ids.
  await api.patch(base, { brief: "Ship v2 by March\nUse Postgres 16\nAdd dark mode" })
  const after = await api.get(base + "/brief")
  expect(after.map((b: { text: string }) => b.text)).toEqual(["Ship v2 by March", "Use Postgres 16", "Add dark mode"])
  expect(after[0].id).toBe(ship.id)
  const all = await api.get(base + "/brief?all=1")
  expect(all.find((b: { id: string }) => b.id === keep.id)).toMatchObject({ removedReason: "Edited by user" })

  // Unknown ids roll back the whole patch.
  patches.push({
    briefOps: [
      { op: "add", text: "Partial" },
      { op: "remove", id: "b:ffffff", reason: "gone" }
    ]
  })
  await expect(api.post(base + "/steward", { job: "reconcile" })).rejects.toMatchObject({ status: 404 })
  expect((await api.get(base + "/brief")).map((b: { text: string }) => b.text)).not.toContain("Partial")
})

it("judges staleness by cited content, follows moved lines and flags deleted files", async ({ onTestFinished }) => {
  const { daemon, api } = await startTestDaemon()
  onTestFinished(daemon.stop)
  const repoPath = makeRepo()
  const file = join(repoPath, "retry.ts")
  writeFileSync(file, "export const a = 1\nexport const retries = 1\nexport const b = 2\n")
  const { id } = await api.post("/projects", { name: "Demo", repoPath })
  const base = "/projects/" + id
  await api.post(base + "/research", {
    title: "Retries",
    finding: "One retry",
    citations: [{ kind: "file", ref: "retry.ts:2", symbol: "retries" }]
  })
  const stale = async () => (await api.get(base + "/research"))[0].stale
  // Same content, new inode and mtime: an editor's atomic save or a branch round trip.
  rmSync(file)
  writeFileSync(file, "export const a = 1\nexport const retries = 1\nexport const b = 2\n")
  expect(await stale()).toBe(false)
  // Unrelated edits elsewhere in the file, and lines moving down, keep it current.
  writeFileSync(file, "// header\n\nexport const a = 10\nexport const retries = 1\nexport const b = 2\n")
  expect(await stale()).toBe(false)
  writeFileSync(file, "export const a = 1\nexport const retries = 3\nexport const b = 2\n")
  expect(await stale()).toBe(true)
  expect((await api.get(base + "/context")).content).not.toContain("One retry")
  // Derived, not latched: restoring the text makes it current again.
  writeFileSync(file, "export const a = 1\nexport const retries = 1\n")
  expect(await stale()).toBe(false)
  rmSync(file)
  expect(await stale()).toBe(true)
  expect((await api.get(base + "/research"))[0].citations[0].symbol).toBe("retries")
})

it("supersedes findings instead of overwriting them and keeps their history", async ({ onTestFinished }) => {
  const { daemon, api } = await startTestDaemon()
  onTestFinished(daemon.stop)
  const { id } = await api.post("/projects", { name: "Demo", repoPath: makeRepo() })
  const base = "/projects/" + id
  const first = await api.post(base + "/research", { title: "Queue", finding: "Uses SQS", citations: [{ kind: "file", ref: "README.md" }] })
  expect(first).toMatchObject({ invalidatedAt: null, supersededBy: null, validFrom: first.createdAt })
  const second = await api.put(base + "/research/" + first.ref, {
    title: "Queue",
    finding: "Uses Kafka since the migration",
    citations: [{ kind: "file", ref: "README.md" }]
  })
  expect(second.id).not.toBe(first.id)
  const current = await api.get(base + "/research")
  expect(current.map((r: { id: string }) => r.id)).toEqual([second.id])
  const history = await api.get(base + "/research?history=1")
  expect(history.find((r: { id: string }) => r.id === first.id)).toMatchObject({
    supersededBy: second.id,
    invalidationReason: "Superseded by " + second.ref
  })
  const record = await api.get(base + "/memory/" + first.ref)
  expect(record.history.map((r: { finding: string }) => r.finding)).toEqual(["Uses SQS", "Uses Kafka since the migration"])
  expect(record.timeline.map((e: { kind: string }) => e.kind)).toContain("research_superseded")
  await expect(
    api.put(base + "/research/" + first.ref, { title: "Queue", finding: "x", citations: [{ kind: "file", ref: "a" }] })
  ).rejects.toMatchObject({
    status: 400
  })
  await api.post(base + "/research/" + second.ref + "/retire", { reason: "Queue removed" })
  expect(await api.get(base + "/research")).toEqual([])
  expect((await api.get(base + "/memory/" + second.ref)).item).toMatchObject({ invalidationReason: "Queue removed", supersededBy: null })
  await expect(api.get(base + "/memory/r:000000")).rejects.toMatchObject({ status: 404 })
})

it("consolidates duplicates, stale findings, harmful brief items and old timeline entries", async ({ onTestFinished }) => {
  const patches: unknown[] = []
  const prompts: string[] = []
  const adapter = scripted(patches)
  const { daemon, api } = await startTestDaemon({
    adapters: [{ ...adapter, start: (input) => (prompts.push(input.prompt ?? ""), adapter.start(input)) }]
  })
  onTestFinished(daemon.stop)
  const repoPath = makeRepo()
  const { id } = await api.post("/projects", { name: "Demo", repoPath, defaultHarness: "mock", brief: "Keep\nMisleading" })
  const base = "/projects/" + id
  const cite = [{ kind: "file", ref: "README.md:1" }]
  const a = await api.post(base + "/research", {
    title: "Retry policy",
    finding: "Payments retry exactly once on timeout",
    citations: cite
  })
  const b = await api.post(base + "/research", {
    title: "Retry policy",
    finding: "Payment calls retry exactly once after a timeout",
    citations: cite
  })
  const c = await api.post(base + "/research", { title: "Docs", finding: "README describes the demo", citations: cite })
  writeFileSync(join(repoPath, "README.md"), "# changed\n")
  const misleading = (await api.get(base + "/brief"))[1]
  patches.push({
    briefOps: [
      { op: "mark", id: misleading.ref, verdict: "harmful" },
      { op: "mark", id: misleading.ref, verdict: "harmful" }
    ]
  })
  await api.post(base + "/steward", { job: "reconcile" })
  for (let i = 0; i < 45; i++) await api.post(base + "/nodes", { kind: "task", title: "Task " + i })
  const oldest = (await api.get(base + "/timeline?limit=500")).at(-1).id

  patches.push({
    upsertResearch: [
      {
        title: "Retry policy",
        finding: "Payments retry once on timeout",
        citations: [{ kind: "file", ref: "README.md:1" }],
        supersedes: [a.ref, b.ref]
      }
    ],
    confirmResearch: [c.ref],
    summarizeTimeline: [{ fromId: oldest, toId: oldest + 4, title: "Project set up", detail: "Brief, findings and first tasks recorded" }]
  })
  const [run] = await api.post(base + "/steward", { job: "consolidate" })
  expect(run).toMatchObject({ job: "consolidate", status: "completed" })
  const evidence = prompts.at(-1)!
  expect(evidence).toContain('"duplicates":[["' + a.ref + '","' + b.ref + '"]]')
  expect(evidence).toContain('"stale":[')

  const research = await api.get(base + "/research")
  expect(research.map((r: { finding: string }) => r.finding).sort()).toEqual([
    "Payments retry once on timeout",
    "README describes the demo"
  ])
  expect(research.every((r: { stale: boolean }) => !r.stale)).toBe(true)
  expect(research.find((r: { id: string }) => r.id === c.id).verifiedAt).not.toBeNull()
  expect((await api.get(base + "/brief")).map((x: { text: string }) => x.text)).toEqual(["Keep"])
  const timeline = await api.get(base + "/timeline?limit=500")
  expect(timeline.some((e: { id: number }) => e.id === oldest)).toBe(false)
  const summary = timeline.find((e: { kind: string }) => e.kind === "timeline_summarized")
  expect(summary.detail).toContain("5 events")
  expect((await api.get(base + "/timeline?limit=500&all=1")).filter((e: { summaryId: number }) => e.summaryId === summary.id)).toHaveLength(
    5
  )

  // Consolidation stays out of the graph, and only it may summarize the timeline.
  patches.push({ upsertNodes: [{ kind: "task", title: "Sneaky" }] })
  await expect(api.post(base + "/steward", { job: "consolidate" })).rejects.toMatchObject({ status: 400 })
  patches.push({ summarizeTimeline: [{ fromId: oldest + 5, toId: oldest + 6, title: "x", detail: "" }] })
  await expect(api.post(base + "/steward", { job: "reconcile" })).rejects.toMatchObject({ status: 400 })
  // Recent events cannot be summarized.
  const newest = timeline[0].id
  patches.push({ summarizeTimeline: [{ fromId: newest - 1, toId: newest, title: "x", detail: "" }] })
  await expect(api.post(base + "/steward", { job: "consolidate" })).rejects.toMatchObject({ status: 400 })
})

it("consolidates automatically after the configured number of digests", async ({ onTestFinished }) => {
  const { daemon, api, dataDir } = await startTestDaemon({
    adapters: [makeMockAdapter({ stewardResponse: JSON.stringify({ timeline: [{ kind: "session_digested", title: "done" }] }) })],
    config: { consolidateAfterDigests: 2 }
  })
  onTestFinished(daemon.stop)
  const cwd = makeRepo()
  const { id } = await api.post("/projects", { name: "Demo", repoPath: cwd, defaultHarness: "mock" })
  const base = "/projects/" + id
  const line =
    JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "x".repeat(400) }] } }) + "\n"
  const digest = async (session: string) => {
    const transcriptPath = join(dataDir, session + ".jsonl")
    writeFileSync(transcriptPath, line + line)
    await api.post("/hooks/ingest", { cwd, harness: "claude", event: "session_start", externalSessionId: session, transcriptPath })
    return api.post(base + "/steward", { job: "digest" })
  }
  expect((await digest("one")).map((r: { job: string }) => r.job)).toEqual(["digest"])
  expect((await digest("two")).map((r: { job: string }) => r.job)).toEqual(["digest", "consolidate"])
  expect((await api.get(base + "/steward")).find((r: { job: string }) => r.job === "consolidate").trigger).toBe("digest_count")
})
