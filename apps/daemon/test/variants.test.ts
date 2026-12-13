import { execSync } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { makeMockAdapter, type HarnessAdapter } from "@agentdesk/harness-core"
import { expect, it } from "vitest"
import { makeRepo, startTestDaemon } from "./helpers"

const scripted = (patches: unknown[], prompts: string[] = []): HarnessAdapter => {
  const mock = makeMockAdapter()
  return {
    ...mock,
    start: (input) => {
      prompts.push(input.prompt ?? "")
      return makeMockAdapter({ stewardResponse: JSON.stringify(patches.shift() ?? {}) }).start(input)
    }
  }
}

it("forks sibling variants from one base, decides them and compares their worktrees", async ({ onTestFinished }) => {
  const patches: unknown[] = []
  const prompts: string[] = []
  const { daemon, api } = await startTestDaemon({ adapters: [scripted(patches, prompts)] })
  onTestFinished(daemon.stop)
  const repoPath = makeRepo()
  const { id } = await api.post("/projects", { name: "Demo", repoPath, defaultHarness: "mock" })
  const base = "/projects/" + id
  const goal = await api.post(base + "/nodes", { kind: "goal", title: "Faster sync" })
  const explore = await api.post(base + "/nodes", { kind: "exploration", title: "Sync strategy", parentId: goal.id })
  const a = await api.post(base + "/nodes/" + explore.id + "/fork", { title: "Polling", summary: "Poll every 5s" })
  const b = await api.post(base + "/nodes/n:" + explore.id.slice(0, 6) + "/fork", { title: "Webhooks" })
  expect(a.node).toMatchObject({ kind: "variant", status: "active", branch: a.workspace.branch, workspaceId: a.workspace.id })
  expect(a.workspace.baseCommit).toBe(b.workspace.baseCommit)
  const graph = await api.get(base + "/graph")
  expect(graph.edges).toContainEqual(expect.objectContaining({ fromNodeId: a.node.id, toNodeId: explore.id, relation: "forked_from" }))
  expect(graph.edges).toContainEqual(expect.objectContaining({ fromNodeId: goal.id, toNodeId: b.node.id, relation: "parent" }))

  writeFileSync(join(a.workspace.path, "sync.ts"), "export const poll = 5\n")
  writeFileSync(join(a.workspace.path, "README.md"), "# polling\n")
  execSync("git add -A && git commit -qm poll", { cwd: a.workspace.path })
  writeFileSync(join(b.workspace.path, "README.md"), "# webhooks\n")

  await expect(api.post(base + "/nodes/" + a.node.id + "/decide", { outcome: "park" })).rejects.toMatchObject({ status: 400 })
  await api.post(base + "/nodes/" + a.node.id + "/decide", { outcome: "park", reason: "Too chatty for mobile" })
  await api.post(base + "/context/compile")
  const context = readFileSync(join(b.workspace.path, ".agentdesk/context.md"), "utf8")
  expect(context).toContain("## Sibling Variants")
  expect(context).toContain("Polling (parked) — Too chatty for mobile")

  await expect(api.post(base + "/steward", { job: "compare", compareNodeIds: [a.node.id] })).rejects.toMatchObject({ status: 400 })
  patches.push({
    comparison: {
      summary: "Webhooks change less code",
      criteria: [
        {
          name: "Scope",
          cells: [
            { nodeId: a.node.id, assessment: "New module" },
            { nodeId: b.node.id, assessment: "Docs only" }
          ]
        }
      ],
      recommendation: "Webhooks"
    }
  })
  const [run] = await api.post(base + "/steward", { job: "compare", compareNodeIds: [a.node.id, b.node.id] })
  expect(run.status).toBe("completed")
  const evidence = prompts.at(-1)!
  expect(evidence).toContain('"overlap":["README.md"]')
  expect(evidence).toContain("Too chatty for mobile")
  const [comparison] = await api.get(base + "/comparisons")
  expect(comparison.recommendation).toBe("Webhooks")
  const polling = comparison.facts.find((f: { nodeId: string }) => f.nodeId === a.node.id)
  expect(polling).toMatchObject({ files: ["README.md", "sync.ts"], overlap: ["README.md"], additions: 2 })
  expect((await api.get(base + "/timeline?kind=variants_compared"))[0].title).toBe("Compared Polling vs Webhooks")

  patches.push({ comparison: { summary: "x", criteria: [{ name: "Scope", cells: [{ nodeId: "other", assessment: "?" }] }] } })
  await expect(api.post(base + "/steward", { job: "compare", compareNodeIds: [a.node.id, b.node.id] })).rejects.toMatchObject({
    status: 400
  })
  patches.push({ comparison: { summary: "x", criteria: [] }, upsertNodes: [{ kind: "task", title: "Sneaky" }] })
  await expect(api.post(base + "/steward", { job: "compare", compareNodeIds: [a.node.id, b.node.id] })).rejects.toMatchObject({
    status: 400
  })

  await api.post(base + "/nodes/" + b.node.id + "/decide", { outcome: "winner", reason: "Simplest" })
  expect((await api.get(base + "/timeline?kind=variant_decided"))[0].title).toBe("Chose Webhooks")
})

it("launches a node in its worktree with attribution variables", async ({ onTestFinished }) => {
  const { daemon, api } = await startTestDaemon()
  onTestFinished(daemon.stop)
  const { id } = await api.post("/projects", {
    name: "Demo",
    repoPath: makeRepo(),
    defaultHarness: "codex",
    setupCommand: "echo ready > setup.txt"
  })
  const base = "/projects/" + id
  const task = await api.post(base + "/nodes", { kind: "task", title: "Add retries" })
  const plan = await api.post(base + "/nodes/" + task.id + "/launch", {})
  expect(plan).toMatchObject({ harness: "codex", command: ["codex"], env: { AGENTDESK_PROJECT: id, AGENTDESK_NODE: task.id } })
  expect(plan.setup.ok).toBe(true)
  expect(readFileSync(join(plan.cwd, "setup.txt"), "utf8")).toBe("ready\n")
  expect(readFileSync(join(plan.cwd, ".agentdesk/context.md"), "utf8")).toContain("Add retries")
  const again = await api.post(base + "/nodes/" + task.id + "/launch", { harness: "claude" })
  expect(again).toMatchObject({ cwd: plan.cwd, command: ["claude"] })
  expect(again.setup).toBeUndefined()
})

it("decomposes a node into new dependent children only", async ({ onTestFinished }) => {
  const patches: unknown[] = []
  const { daemon, api } = await startTestDaemon({ adapters: [scripted(patches)] })
  onTestFinished(daemon.stop)
  const { id } = await api.post("/projects", { name: "Demo", repoPath: makeRepo(), defaultHarness: "mock" })
  const base = "/projects/" + id
  const goal = await api.post(base + "/nodes", { kind: "goal", title: "Payments v2" })
  const other = await api.post(base + "/nodes", { kind: "task", title: "Existing" })
  await expect(api.post(base + "/steward", { job: "decompose" })).rejects.toMatchObject({ status: 400 })
  patches.push({
    upsertNodes: [
      { id: "new:schema", kind: "task", title: "Add schema" },
      { id: "new:api", kind: "task", title: "Add API" },
      { id: "new:client", kind: "exploration", title: "Client retries", parentId: "new:api" }
    ],
    addEdges: [
      { fromNodeId: "new:api", toNodeId: "new:schema", relation: "depends_on" },
      { fromNodeId: "new:schema", toNodeId: other.id, relation: "depends_on" }
    ]
  })
  await api.post(base + "/steward", { job: "decompose", nodeId: goal.id })
  const graph = await api.get(base + "/graph")
  const find = (title: string) => graph.nodes.find((n: { title: string }) => n.title === title).id
  expect(graph.edges).toContainEqual(expect.objectContaining({ fromNodeId: goal.id, toNodeId: find("Add schema"), relation: "parent" }))
  expect(graph.edges).toContainEqual(
    expect.objectContaining({ fromNodeId: find("Add API"), toNodeId: find("Client retries"), relation: "parent" })
  )
  expect(graph.unblockedTaskIds).not.toContain(find("Add API"))

  const before = await api.get(base + "/graph")
  patches.push({ upsertNodes: [{ id: other.id, kind: "task", title: "Renamed" }] })
  await expect(api.post(base + "/steward", { job: "decompose", nodeId: goal.id })).rejects.toMatchObject({ status: 400 })
  patches.push({
    upsertNodes: [{ id: "new:x", kind: "task", title: "X" }],
    addEdges: [{ fromNodeId: other.id, toNodeId: "new:x", relation: "depends_on" }]
  })
  await expect(api.post(base + "/steward", { job: "decompose", nodeId: goal.id })).rejects.toMatchObject({ status: 400 })
  expect(await api.get(base + "/graph")).toEqual(before)
})
