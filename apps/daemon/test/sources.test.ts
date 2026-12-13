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

it("pins references and notes, refreshes them and raises drift only for meaningful changes", async ({ onTestFinished }) => {
  const patches: unknown[] = []
  const prompts: string[] = []
  const { daemon, api } = await startTestDaemon({ adapters: [scripted(patches, prompts)] })
  onTestFinished(daemon.stop)
  const { id } = await api.post("/projects", { name: "Demo", repoPath: makeRepo(), defaultHarness: "mock" })
  const base = "/projects/" + id
  const jira = await api.post(base + "/sources", { kind: "jira", ref: "PAY-13" })
  expect(jira).toMatchObject({ title: "PAY-13", lastSyncedAt: null, snapshotHash: null })
  expect((await api.post(base + "/sources", { kind: "jira", ref: "PAY-13" })).id).toBe(jira.id)
  const note = await api.post(base + "/sources", { kind: "note", ref: "note", rawSnapshot: "Retries are capped\nby finance" })
  expect(note).toMatchObject({ title: "Retries are capped", ref: expect.stringMatching(/^note:/) })
  await expect(api.post(base + "/sources", { kind: "note", ref: "note" })).rejects.toMatchObject({ status: 400 })
  await expect(api.post(base + "/steward", { job: "refresh_sources", sourceRefs: [note.ref] })).rejects.toMatchObject({ status: 400 })

  const read = (rawSnapshot: string, driftSummary: string | null = null) => ({
    upsertSources: [{ kind: "jira", ref: "PAY-13", title: "Payment retries", summary: "Retry once", rawSnapshot, driftSummary }]
  })
  // The first read is a sync, even if the Steward calls it drift.
  patches.push(read("Retry once on timeout", "New"))
  await api.post(base + "/steward", { job: "refresh_sources" })
  expect(prompts.at(-1)).toContain('"previousSnapshot":""')
  expect(prompts.at(-1)).not.toContain(note.ref)
  expect(await api.get(base + "/sources/PAY-13")).toMatchObject({ title: "Payment retries", driftDetected: false })

  // A wording change the Steward does not call drift updates the snapshot quietly.
  patches.push(read("Retry once on a timeout"))
  await api.post(base + "/steward", { job: "refresh_sources" })
  expect((await api.get(base + "/sources/PAY-13")).driftDetected).toBe(false)

  const task = await api.post(base + "/nodes", { kind: "task", title: "Retry once" })
  patches.push({
    ...read("Retry twice on timeout", "Retries raised from one to two"),
    upsertNodes: [{ id: task.id, kind: "task", title: "Retry twice", summary: "PAY-13 now allows two retries" }]
  })
  const [run] = await api.post(base + "/steward", { job: "refresh_sources", sourceRefs: ["PAY-13"] })
  expect(run).toMatchObject({ job: "refresh_sources", status: "completed" })
  expect(prompts.at(-1)).toContain("Retry once on a timeout")
  const drifted = await api.get(base + "/sources/" + jira.id.slice(0, 8))
  expect(drifted).toMatchObject({ driftDetected: true, driftSummary: "Retries raised from one to two" })
  expect((await api.get(base + "/sources"))[0].id).toBe(jira.id)
  expect((await api.get(base + "/nodes")).find((n: { id: string }) => n.id === task.id).title).toBe("Retry twice")
  expect((await api.get(base + "/timeline?kind=source_drifted"))[0].detail).toBe("Retries raised from one to two")
  expect((await api.get(base + "/context")).content).toContain("[DRIFT] PAY-13 Payment retries: Retries raised from one to two")

  await api.post(base + "/sources/PAY-13/ack")
  expect((await api.get(base + "/sources/PAY-13")).driftDetected).toBe(false)
  expect(await api.get(base + "/timeline?kind=drift_acknowledged")).toHaveLength(1)
  expect((await api.get(base + "/context")).content).not.toContain("[DRIFT]")

  // Only the requested sources may change.
  await api.post(base + "/sources", { kind: "url", ref: "https://example.com/spec" })
  patches.push(read("x"))
  await expect(api.post(base + "/steward", { job: "refresh_sources", sourceRefs: ["https://example.com/spec"] })).rejects.toMatchObject({
    status: 400
  })
  // Other jobs still cannot touch sources.
  patches.push(read("y"))
  await expect(api.post(base + "/steward", { job: "reconcile" })).rejects.toMatchObject({ status: 400 })
  await api.del(base + "/sources/PAY-13")
  await expect(api.get(base + "/sources/PAY-13")).rejects.toMatchObject({ status: 404 })
})

it("refuses a refresh with nothing to read", async ({ onTestFinished }) => {
  const { daemon, api } = await startTestDaemon()
  onTestFinished(daemon.stop)
  const { id } = await api.post("/projects", { name: "Demo", repoPath: makeRepo(), defaultHarness: "mock" })
  await expect(api.post("/projects/" + id + "/steward", { job: "refresh_sources" })).rejects.toMatchObject({ status: 400 })
  expect((await api.get("/projects/" + id + "/steward"))[0]).toMatchObject({ status: "failed" })
})
