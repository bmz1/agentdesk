import { parseArgs } from "node:util"
import { CliError, type Client, type Connection, discover, Exit, makeClient } from "./client"
import * as commands from "./commands"
import { INSTRUCTIONS, installSkill, SKILL_FILE, skillStatus } from "./skill"

const USAGE = `usage: agentdesk <command> [options]

  status                 daemon info
  projects               list registered projects
  ui                     print the local Companion Lens URL
  events                 NDJSON change stream
  skill                  print instructions for harnesses
  skill setup            install the project-local Claude Code skill [--dir D]
  skill status | show

global: --json  machine-readable output

exit codes: 0 ok, 1 failed, 2 usage, 3 target missing/ambiguous, 4 daemon unreachable,
            130 interrupted`

const OPTIONS = {
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
  dir: { type: "string" }
} as const

export interface Io {
  readonly stdout: (line: string) => void
  readonly stderr: (line: string) => void
  readonly env: NodeJS.ProcessEnv
  readonly cwd: string
  readonly signal: AbortSignal
  /** Overridable for tests. */
  readonly client?: () => Client
  readonly connection?: () => Connection
}

const usage = (message: string) => new CliError(`${message}\n\n${USAGE}`, Exit.usage)

export const run = async (argv: ReadonlyArray<string>, io: Io): Promise<number> => {
  let parsed
  try {
    parsed = parseArgs({ args: [...argv], options: OPTIONS, allowPositionals: true, strict: true })
  } catch (e) {
    io.stderr(`${(e as Error).message}\n\n${USAGE}`)
    return Exit.usage
  }
  const { values: o, positionals } = parsed
  const [command, ...rest] = positionals
  if (o.help || !command) {
    io.stdout(USAGE)
    return o.help ? Exit.ok : Exit.usage
  }
  const out: commands.Output = { json: !!o.json, write: io.stdout }
  const connection = () => (io.connection ?? (() => discover(io.env)))()
  const client = () => (io.client ?? (() => makeClient(connection())))()

  try {
    switch (command) {
      case "status":
        return await commands.status(client(), out)
      case "projects":
        return await commands.projects(client(), out)
      case "ui": {
        const url = commands.uiUrl(connection())
        out.write(out.json ? JSON.stringify({ url }) : url)
        return Exit.ok
      }
      case "events":
        return await commands.events(client(), out, io.signal)
      case "skill": {
        const sub = rest[0]
        const opts = { dir: o.dir, cwd: io.cwd }
        if (!sub) {
          out.write(INSTRUCTIONS.trimEnd())
          return Exit.ok
        }
        if (sub === "show") {
          out.write(SKILL_FILE.trimEnd())
          return Exit.ok
        }
        if (sub === "status") {
          const s = skillStatus(opts)
          out.write(out.json ? JSON.stringify(s) : `${s.installed ? (s.current ? "installed" : "outdated") : "not installed"}  ${s.path}`)
          return Exit.ok
        }
        if (sub === "setup") {
          const r = installSkill(opts)
          out.write(out.json ? JSON.stringify(r) : `${r.changed ? "installed" : "already current"}  ${r.path}`)
          return Exit.ok
        }
        throw usage(`unknown skill subcommand "${sub}"`)
      }
      default:
        throw usage(`unknown command "${command}"`)
    }
  } catch (e) {
    if (e instanceof CliError) {
      if (o.json) io.stdout(JSON.stringify({ error: e.message, exitCode: e.code, details: e.details }))
      else io.stderr(e.message)
      return e.code
    }
    const message = e instanceof Error ? e.message : String(e)
    if (o.json) io.stdout(JSON.stringify({ error: message, exitCode: Exit.failed }))
    else io.stderr(message)
    return Exit.failed
  }
}

const isMain = () => {
  const entry = process.argv[1]
  return Boolean(entry && (entry.endsWith("/main.ts") || entry.endsWith("/main.js") || entry.endsWith("/agentdesk")))
}

if (isMain()) {
  const ac = new AbortController()
  process.on("SIGINT", () => ac.abort())
  process.on("SIGTERM", () => ac.abort())
  const code = await run(process.argv.slice(2), {
    stdout: (l) => console.log(l),
    stderr: (l) => console.error(l),
    env: process.env,
    cwd: process.cwd(),
    signal: ac.signal
  })
  process.exit(code)
}
