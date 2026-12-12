import { execFileSync } from "node:child_process"
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { Console, Effect } from "effect"
import { CliEnv, Daemon, discover } from "./client"
import { SKILL_FILE } from "./skill"

export const harnesses = ["claude", "codex", "opencode", "antigravity", "all"] as const
const plugin = `import { Plugin } from "@opencode/plugin"
import { spawn } from "node:child_process"
import { openSync, closeSync, writeSync, readFileSync, lstatSync, constants } from "node:fs"
import { join } from "node:path"

export default Plugin.define({
  id: "agentdesk",
  async setup(ctx) {
    if (process.env.AGENTDESK_STEWARD) return
    const cwd = ctx.location.directory
    const dir = join(cwd, ".agentdesk")
    const known = new Set<string>()
    const path = (id: string) => join(dir, "opencode-" + id + ".jsonl")
    function send(id: string, event: string) {
      const child = spawn("agentdesk", ["hook", "opencode", event], { cwd, stdio: ["pipe", "ignore", "ignore"] })
      child.on("error", () => {})
      child.stdin.on("error", () => {})
      child.stdin.end(JSON.stringify({ cwd, session_id: id, transcript_path: path(id) }))
    }
    await ctx.session.hook("context", ({ sessionID, system }) => {
      if (!/^[a-zA-Z0-9_-]+$/.test(sessionID) || known.has(sessionID)) return
      known.add(sessionID)
      send(sessionID, "session_start")
      try {
        if (lstatSync(dir).isDirectory()) system.push({ type: "text", text: readFileSync(join(dir, "context.md"), "utf8").slice(0, 3200) })
      } catch {}
    })
    const controller = new AbortController()
    void (async () => {
      for await (const event of ctx.event.subscribe({ signal: controller.signal, types: ["session.text.ended", "session.tool.called", "session.archived", "session.deleted", "session.compaction.started"] })) {
        const id = event.data.sessionID
        if (!known.has(id)) continue
        if (event.type === "session.compaction.started") send(id, "pre_compact")
        else if (event.type === "session.archived" || event.type === "session.deleted") {
          known.delete(id)
          send(id, "session_end")
        } else {
          const record = event.type === "session.text.ended" ? { role: "assistant", id: event.data.assistantMessageID, text: event.data.text } : { type: "tool", name: event.data.id }
          try {
            if (!lstatSync(dir).isDirectory()) continue
            const fd = openSync(path(id), constants.O_CREAT | constants.O_APPEND | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600)
            try { writeSync(fd, JSON.stringify(record) + "\\n") } finally { closeSync(fd) }
          } catch {}
        }
      }
    })().catch(() => {})
    return () => controller.abort()
  }
})
`

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
export const repoRoot = (cwd: string) => git(cwd, "rev-parse", "--show-toplevel")

function merged(current: string, harness: string) {
  const config = JSON.parse(current)
  if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error("Invalid hook configuration")
  const agy = harness === "antigravity"
  const hooks = agy ? (config.agentdesk ??= {}) : (config.hooks ??= {})
  if (!hooks || typeof hooks !== "object" || Array.isArray(hooks)) throw new Error("Expected an object for hooks")
  const events = agy ? ["SessionStart"] : ["SessionStart", "PreCompact", "SessionEnd"]
  for (const event of events) {
    const entries = (hooks[event] ??= [])
    const command = "agentdesk hook " + harness + " " + event.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase()).slice(1)
    const handler = { type: "command", command }
    if (
      !entries.some(
        (entry: { command?: string; hooks?: { command?: string }[] }) =>
          entry.command === command || entry.hooks?.some((h) => h.command === command)
      )
    )
      entries.push(agy ? handler : { hooks: [handler] })
  }
  return JSON.stringify(config, null, 2) + "\n"
}

export function installHooks(root: string, selection: string) {
  const files = new Map<string, string>()
  const add = (rel: string, content: string, merge = false) => {
    let path = root
    for (const part of rel.split("/")) {
      path = join(path, part)
      if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error("Refusing symbolic link: " + path)
    }
    const prev = existsSync(path) ? readFileSync(path, "utf8") : undefined
    const next = merge ? merged(prev ?? "{}", content) : content
    if (prev !== undefined && !merge && prev !== next) throw new Error("Existing custom file: " + path)
    if (git(root, "ls-files", "--", rel)) throw new Error("Cannot git-exclude tracked file: " + rel)
    files.set(rel, next)
  }
  if (selection === "all" || selection === "claude") {
    add(".claude/settings.local.json", "claude", true)
    add(".claude/skills/agentdesk/SKILL.md", SKILL_FILE)
  }
  if (selection === "all" || selection === "codex") add(".codex/hooks.json", "codex", true)
  if (selection === "all" || selection === "antigravity") add(".agents/hooks.json", "antigravity", true)
  if (selection === "all" || selection === "opencode") add(".opencode/plugins/agentdesk.ts", plugin)
  const exclude = resolve(root, git(root, "rev-parse", "--git-path", "info/exclude"))
  mkdirSync(dirname(exclude), { recursive: true })
  const current = existsSync(exclude) ? readFileSync(exclude, "utf8") : ""
  const missing = [".agentdesk/", ...files.keys()].map((f) => "/" + f).filter((f) => !current.split(/\r?\n/).includes(f))
  if (missing.length) appendFileSync(exclude, (current && !current.endsWith("\n") ? "\n" : "") + missing.join("\n") + "\n")
  for (const [rel, content] of files) {
    const path = join(root, rel)
    mkdirSync(dirname(path), { recursive: true })
    if (!existsSync(path) || readFileSync(path, "utf8") !== content) writeFileSync(path, content, { mode: 0o600 })
  }
  return [...files.keys()]
}

const stdin = Effect.callback<string>((resume) => {
  const stream = process.stdin
  const chunks: Buffer[] = []
  let length = 0
  const end = () => resume(Effect.succeed(Buffer.concat(chunks).toString("utf8")))
  const read = (chunk: Buffer) => {
    chunks.push(chunk)
    length += chunk.length
    if (length > 1000000) end()
  }
  stream.on("data", read).once("end", end)
  return Effect.sync(() => {
    stream.off("data", read).off("end", end).pause()
  })
})

export const hook = (harness: string, name: string) =>
  Effect.gen(function* () {
    const { env, cwd, stdin: input } = yield* CliEnv
    if (env.AGENTDESK_STEWARD) return
    const event = name
      .replace(/([a-z])([A-Z])/g, "$1_$2")
      .replaceAll("-", "_")
      .toLowerCase()
    if (event === "session_start") {
      const pointer =
        "Read @.agentdesk/context.md for the current project brief. Use agentdesk research and agentdesk timeline for details."
      yield* Console.log(
        harness === "antigravity"
          ? JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: pointer } }] })
          : JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: pointer } })
      )
    }
    const client = Daemon.make(yield* discover(env))
    const data = JSON.parse((input ?? (yield* stdin)) || "{}")
    const path = data.transcript_path ?? data.transcriptPath
    yield* client.post("/hooks/ingest", {
      harness,
      event,
      cwd: data.cwd || data.workspacePaths?.[0] || cwd,
      externalSessionId: data.session_id ?? data.conversationId ?? data.sessionID ?? data.externalSessionId,
      transcriptPath: path?.replace(/^~\//, (env.HOME ?? homedir()) + "/"),
      branch: data.branch,
      projectId: env.AGENTDESK_PROJECT,
      nodeId: env.AGENTDESK_NODE
    })
  }).pipe(
    Effect.timeout("55 millis"),
    Effect.catchCause(() => Effect.void)
  )
