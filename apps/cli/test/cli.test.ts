import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { makeRepo, startTestDaemon } from "../../daemon/test/helpers"
import { CliError, Exit, makeClient } from "../src/client"
import { resolveOne } from "../src/commands"
import { run } from "../src/main"
import { SKILL_FILE } from "../src/skill"

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!()
})

const cli = (url: string, env: NodeJS.ProcessEnv = {}, cwd = process.cwd()) => {
  return async (...argv: Array<string>) => {
    const stdout: Array<string> = []
    const stderr: Array<string> = []
    const conn = { url, token: "test-token" }
    const code = await run(argv, {
      stdout: (l) => stdout.push(l),
      stderr: (l) => stderr.push(l),
      env,
      cwd,
      signal: new AbortController().signal,
      connection: () => conn,
      client: () => makeClient(conn)
    })
    return { code, stdout: stdout.join("\n"), stderr: stderr.join("\n"), json: () => JSON.parse(stdout.join("\n")) }
  }
}

describe("target resolution", () => {
  const items = [
    { id: "abcd1234", key: "AD" },
    { id: "abcd5678", key: "WEB" },
    { id: "ffff0000", key: "OPS" }
  ]
  it("prefers exact ids, then keys, then unique prefixes of 4+ characters", () => {
    expect(resolveOne("project", "ffff0000", items, (i) => i.key).id).toBe("ffff0000")
    expect(resolveOne("project", "web", items, (i) => i.key).id).toBe("abcd5678")
    expect(resolveOne("project", "ffff", items).id).toBe("ffff0000")
  })
  it("fails with exit 3 and lists the matches when ambiguous or missing", () => {
    const err = (() => {
      try {
        resolveOne("project", "abcd", items)
      } catch (e) {
        return e as CliError
      }
    })()
    expect(err?.code).toBe(Exit.target)
    expect(err?.details).toEqual({ matches: ["abcd1234", "abcd5678"] })
    expect(() => resolveOne("project", "ff", items)).toThrow(/No project/)
  })
})

describe("agentdesk CLI", () => {
  it("prints usage with exit 2 for bad command lines", async () => {
    const exec = cli("http://127.0.0.1:9")
    expect((await exec()).code).toBe(Exit.usage)
    expect((await exec("frobnicate")).code).toBe(Exit.usage)
    expect((await exec("status", "--bogus")).code).toBe(Exit.usage)
  })

  it("exits 4 when no daemon answers", async () => {
    const r = await cli("http://127.0.0.1:9")("status", "--json")
    expect(r.code).toBe(Exit.unreachable)
    expect(r.json()).toMatchObject({ exitCode: Exit.unreachable })
  })

  it("returns status, registered projects, and the local Companion Lens URL", async () => {
    const { daemon, api } = await startTestDaemon()
    cleanups.push(daemon.stop)
    const repo = makeRepo()
    const project = await api.post("/projects", { name: "Cli App", repoPath: repo, defaultHarness: "mock" })
    const exec = cli(daemon.url, {}, repo)

    const info = await exec("status", "--json")
    expect(info.code).toBe(Exit.ok)
    expect(info.json()).toMatchObject({ activeStewardRuns: 0, observedSessions: 0 })

    const listed = await exec("projects", "--json")
    expect(listed.code).toBe(Exit.ok)
    expect(listed.json().map((p: { id: string }) => p.id)).toContain(project.id)

    const ui = await exec("ui", "--json")
    expect(ui.code).toBe(Exit.ok)
    expect(ui.json().url).toBe(`${daemon.url}/?token=test-token`)
  })

  it("installs the project-local skill file idempotently", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "agentdesk-skill-"))
    const exec = cli("http://127.0.0.1:9", {}, cwd)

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
