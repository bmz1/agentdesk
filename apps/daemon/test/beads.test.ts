import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { makeMockAdapter, type HarnessAdapter } from "@agentdesk/harness-core"
import { afterAll, beforeAll, expect, it } from "vitest"
import { parseIssues } from "../src/services/beads"
import { makeRepo, startTestDaemon } from "./helpers"

const scripted = (patches: unknown[]): HarnessAdapter => {
  const mock = makeMockAdapter()
  return {
    ...mock,
    start: (input) => makeMockAdapter({ stewardResponse: JSON.stringify(patches.shift() ?? {}) }).start(input)
  }
}

// A stand-in for `bd` that keeps issues in .beads/fake.json and logs every call.
const fakeBd = `#!/usr/bin/env node
const fs = require("node:fs")
const file = ".beads/fake.json"
const db = JSON.parse(fs.readFileSync(file, "utf8"))
const args = process.argv.slice(2)
fs.appendFileSync(".beads/calls.log", args.join(" ") + "\\n")
const flag = (name) => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1] }
const save = () => fs.writeFileSync(file, JSON.stringify(db))
const blocked = (i) => (i.dependencies || []).some((d) => d.type === "blocks" && db.issues.find((x) => x.id === d.depends_on_id)?.status !== "closed")
switch (args[0]) {
  case "list": console.log(JSON.stringify(db.issues)); break
  case "ready": console.log(JSON.stringify(db.issues.filter((i) => i.status === "open" && !blocked(i)))); break
  case "create": {
    const issue = { id: "bd-" + ++db.next, title: args[1], description: flag("--description") || "", status: "open", priority: 2, issue_type: flag("--type") || "task", dependencies: [] }
    if (flag("--parent")) issue.dependencies.push({ issue_id: issue.id, depends_on_id: flag("--parent"), type: "parent-child" })
    db.issues.push(issue); save(); console.log(JSON.stringify(issue)); break
  }
  case "close": { const i = db.issues.find((x) => x.id === args[1]); if (!i) { console.error("no issue " + args[1]); process.exit(1) } i.status = "closed"; i.close_reason = flag("--reason"); save(); break }
  case "dep": { db.issues.find((x) => x.id === args[2]).dependencies.push({ issue_id: args[2], depends_on_id: args[3], type: "blocks" }); save(); break }
  default: console.error("unknown " + args[0]); process.exit(2)
}
`

const PATH = process.env.PATH
beforeAll(() => {
  const bin = mkdtempSync(join(tmpdir(), "agentdesk-bd-"))
  writeFileSync(join(bin, "bd"), fakeBd)
  chmodSync(join(bin, "bd"), 0o755)
  process.env.PATH = bin + delimiter + PATH
})
afterAll(() => {
  process.env.PATH = PATH
})

const seed = (repoPath: string) => {
  mkdirSync(join(repoPath, ".beads"))
  writeFileSync(
    join(repoPath, ".beads/fake.json"),
    JSON.stringify({
      next: 2,
      issues: [
        { id: "bd-1", title: "Design API", description: "REST or RPC", status: "open", priority: 1, issue_type: "task" },
        {
          id: "bd-2",
          title: "Build API",
          status: "open",
          priority: 1,
          issue_type: "task",
          dependencies: [{ issue_id: "bd-2", depends_on_id: "bd-1", type: "blocks" }]
        },
        { id: "bd-m", title: "Ping", status: "open", priority: 4, issue_type: "message" }
      ]
    })
  )
  return {
    calls: () => readFileSync(join(repoPath, ".beads/calls.log"), "utf8").trim().split("\n"),
    store: () => JSON.parse(readFileSync(join(repoPath, ".beads/fake.json"), "utf8")),
    write: (db: unknown) => writeFileSync(join(repoPath, ".beads/fake.json"), JSON.stringify(db))
  }
}

it("mirrors Beads tasks, pushes Steward task changes back and leaves AgentDesk-only data alone", async ({ onTestFinished }) => {
  const patches: unknown[] = []
  const { daemon, api } = await startTestDaemon({ adapters: [scripted(patches)] })
  onTestFinished(daemon.stop)
  const repoPath = makeRepo()
  const beads = seed(repoPath)
  const { id } = await api.post("/projects", { name: "Demo", repoPath, defaultHarness: "mock" })
  const base = "/projects/" + id
  const goal = await api.post(base + "/nodes", { kind: "goal", title: "Ship the API" })
  await api.post(base + "/research", {
    title: "Rate limits",
    finding: "100 rps",
    nodeId: goal.id,
    citations: [{ kind: "url", ref: "https://x.dev" }]
  })

  expect(await api.get(base + "/beads")).toMatchObject({ mode: "auto", available: true, reason: null })
  expect(await api.post(base + "/beads/sync")).toMatchObject({ created: 2, edges: 1, pushed: 0 })
  const byRef = async () => {
    const g = await api.get(base + "/graph")
    return { g, node: (ref: string) => g.nodes.find((n: { externalRef: string | null }) => n.externalRef === "beads:" + ref) }
  }
  let { g, node } = await byRef()
  expect(node("bd-1")).toMatchObject({ kind: "task", title: "Design API", summary: "REST or RPC", status: "ready" })
  expect(node("bd-2")).toMatchObject({ status: "open" })
  expect(node("bd-m")).toBeUndefined()
  expect(g.edges).toContainEqual(
    expect.objectContaining({ fromNodeId: node("bd-2").id, toNodeId: node("bd-1").id, relation: "depends_on" })
  )
  // Nothing changed in Beads: a second pull is quiet.
  expect(await api.post(base + "/beads/sync")).toMatchObject({ created: 0, updated: 0, edges: 0 })

  // Decompose adds a task that waits on a mirrored one: Beads gets the issue and the dependency.
  patches.push({
    upsertNodes: [{ id: "new:docs", kind: "task", title: "Write API docs", summary: "Reference pages" }],
    addEdges: [{ fromNodeId: "new:docs", toNodeId: node("bd-2").id, relation: "depends_on" }]
  })
  await api.post(base + "/steward", { job: "decompose", nodeId: goal.id })
  expect(beads.calls()).toContain("create Write API docs --type task --json --description Reference pages")
  expect(beads.calls()).toContain("dep add bd-3 bd-2")
  ;({ g, node } = await byRef())
  expect(node("bd-3")).toMatchObject({ title: "Write API docs", status: "open" })
  expect(g.edges).toContainEqual(expect.objectContaining({ fromNodeId: goal.id, toNodeId: node("bd-3").id, relation: "parent" }))
  expect(g.edges).toContainEqual(
    expect.objectContaining({ fromNodeId: node("bd-3").id, toNodeId: node("bd-2").id, relation: "depends_on" })
  )

  // Reconcile verifies the design task: Beads closes it, and its dependent becomes ready.
  patches.push({ upsertNodes: [{ id: node("bd-1").id, kind: "task", title: "Design API", status: "done", outcomeReason: "RPC chosen" }] })
  await api.post(base + "/steward", { job: "reconcile" })
  expect(beads.calls()).toContain("close bd-1 --reason RPC chosen")
  ;({ node } = await byRef())
  expect(node("bd-1")).toMatchObject({ status: "done", outcomeReason: "RPC chosen" })
  expect(node("bd-2")).toMatchObject({ status: "ready" })

  // An issue deleted in Beads is parked, not deleted; the goal and its research stay.
  const store = beads.store()
  beads.write({ ...store, issues: store.issues.filter((i: { id: string }) => i.id !== "bd-2") })
  expect(await api.post(base + "/beads/sync")).toMatchObject({ removed: 1 })
  ;({ g, node } = await byRef())
  expect(node("bd-2")).toMatchObject({ status: "parked", outcomeReason: "No longer in Beads" })
  expect(g.nodes.find((n: { id: string }) => n.id === goal.id)).toMatchObject({ title: "Ship the API" })
  expect(
    g.edges.some((e: { fromNodeId: string; toNodeId: string }) => e.fromNodeId === node("bd-3").id && e.toNodeId === node("bd-2").id)
  ).toBe(false)
  expect((await api.get(base + "/research")).map((r: { title: string }) => r.title)).toContain("Rate limits")
  expect((await api.get(base + "/timeline")).some((e: { kind: string }) => e.kind === "tasks_synced")).toBe(true)
})

it("stays out of the way when Beads is off or missing, and refuses when it is required", async ({ onTestFinished }) => {
  const { daemon, api } = await startTestDaemon()
  onTestFinished(daemon.stop)
  const plain = makeRepo()
  const a = await api.post("/projects", { name: "Plain", repoPath: plain, defaultHarness: "mock" })
  expect(await api.get("/projects/" + a.id + "/beads")).toMatchObject({ available: false, reason: "No .beads directory in the repository" })
  expect(await api.post("/projects/" + a.id + "/beads/sync")).toMatchObject({ created: 0, pushed: 0 })
  await api.patch("/projects/" + a.id, { beadsMode: "enabled" })
  await expect(api.post("/projects/" + a.id + "/beads/sync")).rejects.toMatchObject({ status: 400 })

  const repo = makeRepo()
  seed(repo)
  const b = await api.post("/projects", { name: "Off", repoPath: repo, defaultHarness: "mock", beadsMode: "off" })
  expect(await api.post("/projects/" + b.id + "/beads/sync")).toMatchObject({ created: 0, status: { available: false } })
  expect((await api.get("/projects/" + b.id + "/graph")).nodes).toHaveLength(0)
})

it("reads both raw dependency edges and show-style dependency records", () => {
  const issues = parseIssues(
    JSON.stringify([
      { id: "a", title: "A", status: "open", dependencies: [{ issue_id: "a", depends_on_id: "b", type: "blocks" }] },
      { id: "c", title: "C", status: "in_progress", dependencies: [{ id: "a", title: "A", dependency_type: "parent-child" }] }
    ])
  )
  expect(issues[0]!.deps).toEqual([{ on: "b", type: "blocks" }])
  expect(issues[1]).toMatchObject({ parent: "a", deps: [{ on: "a", type: "parent-child" }] })
})
