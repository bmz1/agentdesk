import { readFileSync, existsSync } from "node:fs"
import { join } from "node:path"
import { makeMockAdapter } from "@agentdesk/harness-core"
import { expect, it } from "vitest"
import { makeRepo, startTestDaemon, waitFor } from "./helpers"

it("pins scoped evidence, assembles asynchronously, and preserves completed work on subsequent intakes", async ({ onTestFinished }) => {
  const response = {
    briefOps: [{ op: "add", text: "Retry payments once" }],
    upsertSources: [{ ref: "PAY-13", kind: "jira", title: "Payments", summary: "Retry once", rawSnapshot: "One retry" }],
    upsertNodes: [{ kind: "task", title: "Limit retries" }],
    upsertResearch: [{ title: "Retry policy", finding: "One retry only", citations: [{ kind: "source", ref: "PAY-13" }] }]
  }
  const { daemon, api } = await startTestDaemon({ adapters: [makeMockAdapter({ stewardResponse: JSON.stringify(response) })] })
  onTestFinished(daemon.stop)
  const repoPath = makeRepo()
  const { id } = await api.post("/projects", { name: "Demo", repoPath, defaultHarness: "mock", testCommand: "exit 1" })
  const root = "/projects/" + id
  const rawInput =
    "Follow PAY-13 and PAY-13. See https://x.atlassian.net/wiki/pages/1, https://x.slack.com/archives/2 and https://github.com/x/y."
  const submit = async (input: string) => {
    const row = await api.post(root + "/intakes", { rawInput: input })
    expect(row.status).toBe("processing")
    await waitFor(async () =>
      (await api.get(root + "/intakes")).find((r: { id: string; status: string }) => r.id === row.id && r.status === "assembled")
    )
  }
  await submit(rawInput)
  const sources = await api.get(root + "/sources")
  expect(sources.map((x: { kind: string }) => x.kind).sort()).toEqual(["confluence", "github", "jira", "note", "slack"])
  expect(sources).toContainEqual(expect.objectContaining({ ref: "PAY-13", snapshotHash: expect.stringMatching(/^[a-f0-9]{64}$/) }))
  expect((await api.get(root + "/research"))[0].citations[0].ref).toBe("PAY-13")
  expect(await api.get(root + "/research?q=")).toHaveLength(1)
  const task = (await api.get(root + "/nodes")).find((n: { kind: string }) => n.kind === "task")
  await api.patch(root + "/nodes/" + task.id, { status: "done" })
  await submit("Follow up PAY-13")
  const graph = await api.get(root + "/graph")
  expect(graph.nodes).toHaveLength(2)
  expect(graph.edges[0].toNodeId).toBe(task.id)
  expect(graph.unblockedTaskIds).toEqual([])
  expect(await api.get(root + "/timeline?kind=context_assembled")).toHaveLength(2)
  const path = join(repoPath, ".agentdesk/context.md")
  await waitFor(async () => existsSync(path) && readFileSync(path, "utf8").includes("Retry payments once"))
})
it("retains the input on validation failure, rolls back changes and permits retry", async ({ onTestFinished }) => {
  const mock = makeMockAdapter()
  let attempts = 0
  const { daemon, api } = await startTestDaemon({
    adapters: [
      {
        ...mock,
        start: (i) =>
          attempts++
            ? mock.start(i)
            : makeMockAdapter({
                stewardResponse: JSON.stringify({
                  briefOps: [{ op: "add", text: "Bad" }],
                  upsertSources: [{ ref: "OTHER-1", kind: "jira", title: "Unknown", summary: "" }]
                })
              }).start(i)
      }
    ]
  })
  onTestFinished(daemon.stop)
  const { id } = await api.post("/projects", { name: "Demo", repoPath: makeRepo(), defaultHarness: "mock" })
  const root = "/projects/" + id
  const rawInput = "Verbatim\nnotes"
  const row = await api.post(root + "/intakes", { rawInput, assemble: false })
  const retry = () => api.post(root + "/intakes/" + row.id + "/assemble")
  expect(row.status).toBe("pending")
  expect(await api.get(root + "/steward")).toHaveLength(0)
  await retry()
  const status = async () => (await api.get(root + "/intakes"))[0].status
  await waitFor(async () => (await status()) === "failed")
  expect((await api.get(root)).brief).toBe("")
  expect((await api.get(root + "/sources"))[0].rawSnapshot).toBe(rawInput)
  await retry()
  await waitFor(async () => (await status()) === "assembled")
  expect((await api.get(root)).brief).toBe(rawInput)
  await expect(retry()).rejects.toMatchObject({ status: 400 })
})

it("registers context once and links new tasks, research and events regardless of proposal order", async ({ onTestFinished }) => {
  const response = {
    upsertNodes: [
      { id: "new:ship", kind: "task", title: "Ship", parentId: "new:plan" },
      { id: "new:plan", kind: "exploration", title: "Plan" },
      { id: "new:test", kind: "task", title: "Verify" }
    ],
    addEdges: [{ relation: "depends_on", fromNodeId: "new:ship", toNodeId: "new:test" }],
    upsertResearch: [{ title: "Tests", finding: "Run offline", nodeId: "new:test", citations: [{ kind: "file", ref: "README.md" }] }],
    timeline: [{ kind: "task_updated", title: "Shipping", nodeId: "new:ship" }]
  }
  const { daemon, api } = await startTestDaemon({ adapters: [makeMockAdapter({ stewardResponse: JSON.stringify(response) })] })
  onTestFinished(daemon.stop)
  const request = { name: "Deployment", repoPath: makeRepo(), defaultHarness: "mock" }
  await expect(api.post("/projects", { ...request, initialContext: "  " })).rejects.toMatchObject({ status: 400 })
  expect(await api.get("/projects")).toEqual([])
  const { id } = await api.post("/projects", { ...request, initialContext: "Release offline" })
  const root = "/projects/" + id
  await waitFor(async () => (await api.get(root + "/intakes"))[0]?.status === "assembled")
  const g = await api.get(root + "/graph")
  const find = (title: string) => g.nodes.find((n: { title: string }) => n.title === title).id
  expect(g.unblockedTaskIds).toEqual([find("Verify")])
  expect(g.edges).toContainEqual(expect.objectContaining({ relation: "parent", fromNodeId: find("Plan"), toNodeId: find("Ship") }))
  expect((await api.get(root + "/research"))[0].nodeId).toBe(find("Verify"))
  expect((await api.get(root + "/timeline?kind=task_updated"))[0].nodeId).toBe(find("Ship"))
  await api.patch(root + "/nodes/" + find("Verify"), { status: "done" })
  expect((await api.get(root + "/graph")).unblockedTaskIds).toEqual([find("Ship")])
  await api.post(root + "/intakes", { rawInput: "Additional notes" })
  await waitFor(async () => (await api.get(root + "/intakes")).filter((i: { status: string }) => i.status === "assembled").length === 2)
  expect((await api.get(root + "/graph")).nodes).toHaveLength(4)
  expect(await api.get(root + "/research")).toHaveLength(1)
})

it("rolls back an intake that tries to block existing work", async ({ onTestFinished }) => {
  const mock = makeMockAdapter()
  let proposal = {}
  const { daemon, api } = await startTestDaemon({
    adapters: [{ ...mock, start: (input) => makeMockAdapter({ stewardResponse: JSON.stringify(proposal) }).start(input) }]
  })
  onTestFinished(daemon.stop)
  const { id } = await api.post("/projects", { name: "Demo", repoPath: makeRepo(), defaultHarness: "mock", initialContext: "Ship" })
  const root = "/projects/" + id
  await waitFor(async () => (await api.get(root + "/intakes"))[0]?.status === "assembled")
  const graph = await api.get(root + "/graph")
  expect(graph.unblockedTaskIds).toHaveLength(1)
  proposal = {
    briefOps: [{ op: "add", text: "Rewritten" }],
    upsertNodes: [{ id: "new:extra", kind: "task", title: "Extra work" }],
    addEdges: [{ relation: "blocks", fromNodeId: "new:extra", toNodeId: graph.unblockedTaskIds[0] }]
  }
  const intake = await api.post(root + "/intakes", { rawInput: "More ideas" })
  await waitFor(async () =>
    (await api.get(root + "/intakes")).some((i: { id: string; status: string }) => i.id === intake.id && i.status === "failed")
  )
  expect(await api.get(root + "/graph")).toEqual(graph)
  expect((await api.get(root)).brief).toBe("Ship")
})
