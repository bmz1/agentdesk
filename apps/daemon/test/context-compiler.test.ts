import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { it, expect } from "vitest"
import { Workspaces } from "../src/services/workspaces"
import { makeRepo, startTestDaemon } from "./helpers"

it("compiles bounded, deterministic Git-excluded context and invalidates stale evidence", async ({ onTestFinished }) => {
  const { daemon, api } = await startTestDaemon()
  onTestFinished(daemon.stop)
  const repoPath = makeRepo()
  const { id } = await api.post("/projects", { name: "Demo", repoPath, brief: "x".repeat(9000) })
  const base = "/projects/" + id
  await api.post(base + "/nodes", { kind: "dead_end", title: "Polling", outcomeReason: "too slow" })
  const item = { title: "Memory", finding: "walrus", citations: [{ kind: "file", ref: "README.md:1" }] }
  await expect(api.post(base + "/research", { ...item, citations: [] })).rejects.toMatchObject({ status: 400 })
  await api.post(base + "/research", item)
  expect(await api.get(base + "/research?q=walrus")).toHaveLength(1)
  const { content, charCount, branch } = await api.post(base + "/context/compile")
  expect(branch).toBe("main")
  expect(charCount).toBeLessThanOrEqual(3200)
  for (const s of ["too slow", "walrus", "README.md:1", "agentdesk timeline", "init"]) expect(content).toContain(s)
  expect((await api.post(base + "/context/compile")).content).toBe(content)
  const path = join(repoPath, ".agentdesk/context.md")
  expect(readFileSync(path, "utf8")).toBe(content)
  expect(statSync(path).mode & 0o222).toBe(0)
  expect(readFileSync(join(repoPath, ".git/info/exclude"), "utf8").match(/agentdesk/g)).toHaveLength(1)
  writeFileSync(join(repoPath, "README.md"), "changed")
  expect((await api.get(base + "/research"))[0].stale).toBe(true)
  expect((await api.get(base + "/context")).content).not.toContain("walrus")
})
it("checks project boundaries and resolves both directions of dependencies", async ({ onTestFinished }) => {
  const { daemon, api } = await startTestDaemon()
  onTestFinished(daemon.stop)
  const project = async (name: string) => "/projects/" + (await api.post("/projects", { name, repoPath: makeRepo() })).id
  const base = await project("One")
  const task = async (title: string, url = base) => (await api.post(url + "/nodes", { kind: "task", title })).id
  const a = await task("A"),
    b = await task("B"),
    c = await task("C")
  const edge = (fromNodeId: string, toNodeId: string, relation = "blocks") => api.post(base + "/edges", { fromNodeId, toNodeId, relation })
  await edge(a, b)
  await edge(c, b, "depends_on")
  await expect(edge(c, a)).rejects.toMatchObject({ status: 400 })
  await expect(edge(a, await task("D", await project("Two")))).rejects.toMatchObject({ status: 404 })
  expect((await api.get(base + "/graph")).unblockedTaskIds).toEqual([a])
  await api.patch(base + "/nodes/" + a, { status: "merged" })
  expect((await api.get(base + "/graph")).unblockedTaskIds).toEqual([b])
})

it("scopes focus to the allocated worktree and preserves user-owned context files", async ({ onTestFinished }) => {
  const { daemon, api } = await startTestDaemon()
  onTestFinished(daemon.stop)
  const repoPath = makeRepo()
  const project = await api.post("/projects", { name: "Branches", repoPath })
  const base = "/projects/" + project.id
  const node = await api.post(base + "/nodes", { kind: "task", title: "Investigate", summary: "Test a separate approach" })
  const ws = await daemon.runtime.runPromise(Workspaces.use((w) => w.allocate({ project, slug: "investigate", nodeId: node.id })))
  await api.post(base + "/context/compile")
  expect(readFileSync(join(ws.path, ".agentdesk/context.md"), "utf8")).toContain("Test a separate approach")
  expect(readFileSync(join(repoPath, ".agentdesk/context.md"), "utf8")).not.toContain("Test a separate approach")
  expect(await api.get(base + "/context?nodeId=" + node.id)).toMatchObject({ branch: ws.branch, nodeId: node.id })
  const { session } = await api.post("/hooks/ingest", {
    cwd: ws.path,
    event: "session_start",
    harness: "codex",
    externalSessionId: "in-tree"
  })
  expect(session.nodeId).toBe(node.id)
  const other = makeRepo()
  const path = join(other, ".agentdesk/context.md")
  mkdirSync(join(other, ".agentdesk"))
  writeFileSync(path, "Personal notes")
  const { id } = await api.post("/projects", { name: "Other", repoPath: other })
  await expect(api.post("/projects/" + id + "/context/compile")).rejects.toMatchObject({ status: 400 })
  expect(readFileSync(path, "utf8")).toBe("Personal notes")
})
