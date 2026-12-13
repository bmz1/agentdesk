import { mkdtempSync, readFileSync, mkdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { NodeServices } from "@effect/platform-node"
import { Console, Effect, Layer } from "effect"
import { afterEach, describe, expect, it } from "vitest"
import { makeMockAdapter, makeRepo, startTestDaemon } from "../../daemon/test/helpers"
import { CliEnv, sseParser } from "../src/client"
import { program, resolveOne } from "../src/commands"
import { handleMcp } from "../src/mcp"
import { CliFailure, Exit } from "../src/errors"
import { SKILL_FILE } from "../src/skill"

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!()
})

/** Runs the real CLI program in-process with a captured console and the given environment. */
const cli = (env: Record<string, string | undefined>, cwd = process.cwd(), stdin = "") => {
  return async (...argv: Array<string>) => {
    const stdout: Array<string> = []
    const stderr: Array<string> = []
    const console: Console.Console = {
      ...globalThis.console,
      log: (...args: ReadonlyArray<unknown>) => void stdout.push(args.join(" ")),
      error: (...args: ReadonlyArray<unknown>) => void stderr.push(args.join(" "))
    }
    const code = await Effect.runPromise(
      program(argv).pipe(
        Effect.provide(Layer.mergeAll(NodeServices.layer, Layer.succeed(CliEnv, { env, cwd, stdin }))),
        Effect.provideService(Console.Console, console)
      )
    )
    return { code, stdout: stdout.join("\n"), stderr: stderr.join("\n"), json: () => JSON.parse(stdout.join("\n")) }
  }
}

/** Points the CLI at `url` without touching the user's ~/.agentdesk. */
const daemonEnv = (url: string) => ({
  AGENTDESK_URL: url,
  AGENTDESK_TOKEN: "test-token",
  AGENTDESK_HOME: mkdtempSync(join(tmpdir(), "agentdesk-home-"))
})

describe("target resolution", () => {
  const items = [
    { id: "abcd1234", key: "AD" },
    { id: "abcd5678", key: "WEB" },
    { id: "ffff0000", key: "OPS" }
  ]
  const resolve = (query: string, key?: (i: (typeof items)[number]) => string) => Effect.runSync(resolveOne("project", query, items, key))
  const failure = (query: string) => Effect.runSync(Effect.flip(resolveOne("project", query, items)))

  it("prefers exact ids, then keys, then unique prefixes of 4+ characters", () => {
    expect(resolve("ffff0000", (i) => i.key).id).toBe("ffff0000")
    expect(resolve("web", (i) => i.key).id).toBe("abcd5678")
    expect(resolve("ffff").id).toBe("ffff0000")
  })
  it("fails with exit 3 and lists the matches when ambiguous or missing", () => {
    const ambiguous = failure("abcd")
    expect(ambiguous).toBeInstanceOf(CliFailure)
    expect(ambiguous.code).toBe(Exit.target)
    expect(ambiguous.details).toEqual({ matches: ["abcd1234", "abcd5678"] })
    expect(failure("ff").message).toMatch(/No project/)
  })
})

describe("server-sent events parser", () => {
  it("joins chunks, multi-line data and CRLF, and drops ready events", () => {
    const parse = sseParser()
    expect(parse("event: ready\ndata: {}\n\nevent: notice\r\ndata: a")).toEqual([])
    expect(parse("\ndata: b\n\n")).toEqual([{ event: "notice", data: "a\nb" }])
  })
})

describe("agentdesk CLI", () => {
  it("prints usage with exit 2 for bad command lines", async () => {
    const exec = cli(daemonEnv("http://127.0.0.1:9"))
    expect((await exec()).code).toBe(Exit.usage)
    expect((await exec("frobnicate")).code).toBe(Exit.usage)
    const badFlag = await exec("status", "--bogus")
    expect(badFlag.code).toBe(Exit.usage)
    expect(badFlag.stderr).toMatch(/--bogus/)
  })

  it("exits 4 when no daemon answers or none is discovered", async () => {
    const r = await cli(daemonEnv("http://127.0.0.1:9"))("status", "--json")
    expect(r.code).toBe(Exit.unreachable)
    expect(r.json()).toMatchObject({ exitCode: Exit.unreachable })

    const missing = await cli({ AGENTDESK_HOME: mkdtempSync(join(tmpdir(), "agentdesk-home-")) })("projects")
    expect(missing.code).toBe(Exit.unreachable)
    expect(missing.stderr).toMatch(/No AgentDesk daemon found/)
  })

  it("returns status, registered projects, and the local Companion Lens URL", async () => {
    const { daemon, api } = await startTestDaemon()
    cleanups.push(daemon.stop)
    const repo = makeRepo()
    const project = await api.post("/projects", { name: "Cli App", repoPath: repo, defaultHarness: "mock" })
    const exec = cli(daemonEnv(daemon.url), repo)

    const info = await exec("status", "--json")
    expect(info.code).toBe(Exit.ok)
    expect(info.json()).toMatchObject({ activeStewardRuns: 0, observedSessions: 0 })

    const listed = await exec("--json", "projects")
    expect(listed.code).toBe(Exit.ok)
    expect(listed.json().map((p: { id: string }) => p.id)).toContain(project.id)

    const ui = await exec("ui", "--json")
    expect(ui.code).toBe(Exit.ok)
    expect(ui.json().url).toBe(`${daemon.url}/?token=test-token`)
  })

  it("installs the project-local skill file idempotently, without a daemon", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "agentdesk-skill-"))
    const exec = cli({ AGENTDESK_HOME: mkdtempSync(join(tmpdir(), "agentdesk-home-")) }, cwd)

    const before = await exec("skill", "status", "--json")
    expect(before.json()).toMatchObject({ installed: false })

    const first = await exec("skill", "setup", "--json")
    expect(first.code).toBe(Exit.ok)
    expect(first.json()).toMatchObject({ changed: true })
    expect(readFileSync(join(cwd, ".claude/skills/agentdesk/SKILL.md"), "utf8")).toBe(SKILL_FILE)

    const second = await exec("skill", "setup", "--json")
    expect(second.json()).toMatchObject({ changed: false })
  })
})

it("merges project hooks idempotently and supports cross-harness recall", async () => {
  const { daemon, api } = await startTestDaemon()
  cleanups.push(daemon.stop)
  const cwd = makeRepo()
  const exec = cli(daemonEnv(daemon.url), cwd)
  for (const file of [".claude/settings.local.json", ".codex/hooks.json", ".agents/hooks.json"]) {
    mkdirSync(join(cwd, file.split("/")[0]!))
    writeFileSync(
      join(cwd, file),
      JSON.stringify(
        file.startsWith(".agents")
          ? { custom: { SessionStart: [{ command: "keep" }] } }
          : { hooks: { SessionStart: [{ hooks: [{ type: "command", command: "keep" }] }] }, extra: true }
      )
    )
  }
  const first = await exec("init", "--json")
  expect(first.code, first.stderr + first.stdout).toBe(0)
  const { files, project } = first.json()
  expect(files).toHaveLength(5)
  const read = () => [...files, ".git/info/exclude", ".agentdesk/context.md"].map((f) => readFileSync(join(cwd, f), "utf8"))
  const before = read()
  expect((await exec("init", "--harness", "all")).code).toBe(0)
  expect(read()).toEqual(before)
  expect(await api.get("/projects")).toHaveLength(1)
  for (const [file, h] of [
    [".claude/settings.local.json", "claude"],
    [".codex/hooks.json", "codex"],
    [".agents/hooks.json", "antigravity"]
  ] as const) {
    const config = readFileSync(join(cwd, file), "utf8")
    expect(config).toContain("keep")
    expect(config).toContain("agentdesk hook " + h + " session_start")
    expect(config).not.toContain('"Stop"')
    expect(readFileSync(join(cwd, ".git/info/exclude"), "utf8")).toContain("/" + file)
  }
  expect((await exec("note", "Cap retries", "--cite", "README.md:1")).code).toBe(0)
  expect((await exec("research", "retries", "--json")).json()).toHaveLength(1)
  expect((await exec("brief")).stdout).toContain("Cap retries")
  expect((await exec("timeline", "--limit", "1", "--json")).json()[0].kind).toBe("research_captured")
  await api.patch("/projects/" + project.id, { stewardHarness: "mock" })
  expect((await exec("sync", "--json")).json().runs[0].job).toBe("reconcile")
})
it("does not block when offline or recursively ingest Steward hooks", async () => {
  const env = daemonEnv("http://127.0.0.1:9")
  expect(await cli(env)("hook", "claude", "session_end")).toMatchObject({ code: 0, stderr: "" })
  expect(await cli({ ...env, AGENTDESK_STEWARD: "1" })("hook", "codex", "session_start")).toMatchObject({ code: 0, stdout: "" })
})
it("uses Antigravity conversation metadata and explicit sync for planner turns", async () => {
  const { daemon, api, dataDir } = await startTestDaemon()
  cleanups.push(daemon.stop)
  const cwd = makeRepo()
  const transcriptPath = join(dataDir, "transcript.jsonl")
  writeFileSync(transcriptPath, (JSON.stringify({ type: "PLANNER_RESPONSE", content: "evidence" }) + "\n").repeat(2))
  const exec = cli(daemonEnv(daemon.url), cwd, JSON.stringify({ cwd, conversationId: "ag1", transcriptPath }))
  const { project, files } = (await exec("init", "--harness", "antigravity", "--json")).json()
  expect(files).toEqual([".agents/hooks.json"])
  expect(project.defaultHarness).toBe("antigravity")
  const root = "/projects/" + project.id
  await api.patch(root, { stewardHarness: "mock" })
  const result = await exec("hook", "antigravity", "SessionStart")
  expect(result.json().injectSteps[0].systemMessage.systemMessage).toContain(".agentdesk/context.md")
  expect((await api.get(root + "/sessions"))[0]).toMatchObject({ externalSessionId: "ag1", transcriptPath, lastDigestCursor: 0 })
  expect((await exec("sync", "--json")).json().runs.map((r: { job: string }) => r.job)).toEqual(["digest", "reconcile"])
})

it("accepts intake arguments and piped notes verbatim", async () => {
  const { daemon, api } = await startTestDaemon()
  cleanups.push(daemon.stop)
  const cwd = makeRepo()
  await api.post("/projects", { name: "Demo", repoPath: cwd, defaultHarness: "mock" })
  const exec = cli(daemonEnv(daemon.url), cwd, "More notes\nENG-22\n")
  expect((await exec("intake", "Initial notes", "--json")).json().rawInput).toBe("Initial notes")
  expect((await exec("intake", "--json")).json().rawInput).toBe("More notes\nENG-22\n")
})

it("recalls memory in stages: search, timeline, then one item by short ref", async () => {
  const { daemon, api } = await startTestDaemon()
  cleanups.push(daemon.stop)
  const cwd = makeRepo()
  const { id } = await api.post("/projects", { name: "Demo", repoPath: cwd, defaultHarness: "mock", brief: "Ship v2" })
  const exec = cli(daemonEnv(daemon.url), cwd)
  const first = (await exec("note", "Uses SQS", "--cite", "README.md:1", "--json")).json()
  const second = (await exec("note", "Uses Kafka", "--cite", "README.md:1", "--supersedes", first.ref, "--json")).json()
  expect((await exec("research")).stdout).toBe("[" + second.ref + "] Uses Kafka (README.md:1)")
  expect((await exec("research", "--history")).stdout).toContain("[" + first.ref + "] [superseded] Uses SQS")
  const shown = (await exec("show", first.ref)).stdout
  expect(shown).toContain("Versions:")
  expect(shown).toContain("Uses Kafka")
  const brief = (await api.get("/projects/" + id + "/brief"))[0]
  expect((await exec("show", brief.ref)).stdout).toContain("Ship v2")
  expect((await exec("brief")).stdout).toContain("[" + brief.ref + "]")
  expect(await exec("show", "r:ffffff")).toMatchObject({ code: Exit.target })
})

it("answers MCP tool calls through the daemon", async () => {
  const calls: string[] = []
  const backend = {
    get: (path: string) => (calls.push(path), Effect.succeed(path === "/context" ? { content: "# ctx" } : [{ ref: "r:abc123" }]))
  }
  const run = (method: string, params?: Record<string, unknown>) =>
    Effect.runPromise(handleMcp({ jsonrpc: "2.0", id: 1, method, params }, backend)) as Promise<any>
  expect((await run("initialize", { protocolVersion: "2025-06-18" })).result.capabilities).toEqual({ tools: {} })
  expect(await Effect.runPromise(handleMcp({ jsonrpc: "2.0", method: "notifications/initialized" }, backend))).toBeUndefined()
  expect((await run("tools/list")).result.tools.map((t: { name: string }) => t.name)).toEqual([
    "agentdesk_search",
    "agentdesk_timeline",
    "agentdesk_get",
    "agentdesk_brief"
  ])
  expect(
    (await run("tools/call", { name: "agentdesk_search", arguments: { query: "kafka queue", history: true } })).result.content[0].text
  ).toContain("r:abc123")
  expect((await run("tools/call", { name: "agentdesk_brief", arguments: {} })).result.content[0].text).toBe("# ctx")
  await run("tools/call", { name: "agentdesk_get", arguments: { ref: "r:abc123" } })
  expect(calls).toEqual(["/research?q=kafka%20queue&history=1", "/context", "/memory/r%3Aabc123"])
  expect((await run("tools/call", { name: "nope" })).error.code).toBe(-32602)
  expect((await run("resources/list")).error.code).toBe(-32601)
})

it("pins sources, shows them and refreshes them for drift", async () => {
  const { daemon, api } = await startTestDaemon({
    adapters: [
      makeMockAdapter({
        stewardResponse: JSON.stringify({
          upsertSources: [{ kind: "jira", ref: "PAY-13", title: "Retries", summary: "Retry once", rawSnapshot: "Retry once" }]
        })
      })
    ]
  })
  cleanups.push(daemon.stop)
  const cwd = makeRepo()
  await api.post("/projects", { name: "Demo", repoPath: cwd, defaultHarness: "mock" })
  const exec = cli(daemonEnv(daemon.url), cwd)
  expect((await exec("pin", "PAY-13", "--json")).json()).toMatchObject({ kind: "jira", ref: "PAY-13" })
  expect((await exec("pin", "https://acme.slack.com/archives/C1/p2", "--json")).json().kind).toBe("slack")
  expect((await exec("pin", "--note", "Finance caps retries", "--json")).json().kind).toBe("note")
  expect((await exec("pin")).code).toBe(Exit.usage)
  expect((await exec("source")).stdout).toContain("PAY-13 (reference only)")
  const refreshed = (await exec("refresh", "PAY-13", "--json")).json()
  expect(refreshed.runs[0]).toMatchObject({ job: "refresh_sources", status: "completed" })
  expect((await exec("source", "PAY-13")).stdout).toContain("Retry once")
  expect((await exec("source", "nope")).code).toBe(Exit.target)
})

it("forks, launches, decides and decomposes from the command line", async () => {
  const { daemon, api } = await startTestDaemon()
  cleanups.push(daemon.stop)
  const cwd = makeRepo()
  const { id } = await api.post("/projects", { name: "Demo", repoPath: cwd, defaultHarness: "codex" })
  const task = await api.post("/projects/" + id + "/nodes", { kind: "task", title: "Sync" })
  const exec = cli(daemonEnv(daemon.url), cwd)
  const forked = (await exec("fork", task.id.slice(0, 6), "--title", "Polling", "--json")).json()
  expect(forked.node.kind).toBe("variant")
  const printed = await exec("launch", forked.node.id, "--print-cmd")
  expect(printed.stdout).toBe(
    "cd " + forked.workspace.path + " && AGENTDESK_PROJECT=" + id + " AGENTDESK_NODE=" + forked.node.id + " codex"
  )
  const marker = join(forked.workspace.path, "opened")
  expect((await exec("launch", forked.node.id, "--terminal", "echo {cwd} > " + marker)).code).toBe(0)
  expect(readFileSync(marker, "utf8").trim()).toBe(forked.workspace.path)
  expect((await exec("decide", forked.node.id, "--winner", "--park", "x")).code).toBe(Exit.usage)
  expect((await exec("decide", forked.node.id, "--dead-end", "Too slow")).stdout).toBe("Polling · dead_end · Too slow")
  expect((await exec("compare", forked.node.id)).code).toBe(Exit.usage)
})
