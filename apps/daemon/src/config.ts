import { randomBytes } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { Config, Context, Effect, Layer, Option, Redacted, Schema } from "effect"

export interface DaemonConfigShape {
  readonly version: string
  readonly dataDir: string
  readonly dbPath: string
  readonly worktreesDir: string
  readonly host: string
  readonly port: number
  /** Per-install secret required on every API request. Redacted so it never lands in logs or spans. */
  readonly token: Redacted.Redacted<string>
  readonly allowedOrigins: ReadonlyArray<string>
  /** True when supervised by launchd/systemd. */
  readonly persistent: boolean
  /** Command prefix confining harness processes; required for "unrestricted" mode. `{cwd}` is substituted. */
  readonly sandboxPrefix: ReadonlyArray<string> | undefined
  /** Retention window for ended observed sessions and completed steward runs. */
  readonly retentionDays: number
  /** Run the Steward `consolidate` job after this many completed digests (0 disables). */
  readonly consolidateAfterDigests: number
  /** Run `consolidate` once a project with new digests has had no session activity for this long (0 disables). */
  readonly consolidateIdleMinutes: number
  /** Built `@agentdesk/web` static bundle served at `/` when present. */
  readonly webDistDir: string | undefined
  readonly logFile: string | undefined
  /** OTLP/HTTP collector base URL; tracing export is enabled when set. */
  readonly otlpEndpoint: string | undefined
}

/** Test/embedding overrides; `token` may be given as plain text. */
export type ConfigOverrides = Partial<Omit<DaemonConfigShape, "token">> & { readonly token?: string }

export class DaemonConfig extends Context.Service<DaemonConfig, DaemonConfigShape>()("agentdesk/DaemonConfig") {}

export const VERSION = "0.2.0"

export const defaultDataDir = () => process.env.AGENTDESK_HOME ?? join(homedir(), ".agentdesk")

export interface ConnectionFile {
  readonly url: string
  readonly token: string
  readonly pid: number
  readonly version: string
}

export const connectionFilePath = (dataDir: string) => join(dataDir, "daemon.json")

/** AGENTDESK_SANDBOX_CMD: a JSON array (preferred) or a whitespace-separated command prefix. */
export const parseSandbox = (raw: string | undefined): ReadonlyArray<string> | undefined => {
  if (!raw?.trim()) return undefined
  if (raw.trim().startsWith("[")) return JSON.parse(raw) as Array<string>
  return raw.trim().split(/\s+/)
}

const EnvConfig = Config.all({
  home: Config.String("AGENTDESK_HOME").pipe(Config.withDefault(join(homedir(), ".agentdesk"))),
  port: Config.schema(
    Schema.NumberFromString.check(Schema.isInt(), Schema.isBetween({ minimum: 0, maximum: 65535 })),
    "AGENTDESK_PORT"
  ).pipe(Config.withDefault(4317)),
  token: Config.Redacted("AGENTDESK_TOKEN").pipe(Config.option),
  allowedOrigins: Config.String("AGENTDESK_ALLOWED_ORIGINS").pipe(Config.withDefault("")),
  persistent: Config.String("AGENTDESK_PERSISTENT").pipe(Config.withDefault("0")),
  sandbox: Config.String("AGENTDESK_SANDBOX_CMD").pipe(Config.option),
  retentionDays: Config.Int("AGENTDESK_RETENTION_DAYS").pipe(Config.withDefault(90)),
  consolidateAfterDigests: Config.Int("AGENTDESK_CONSOLIDATE_AFTER_DIGESTS").pipe(Config.withDefault(10)),
  consolidateIdleMinutes: Config.Int("AGENTDESK_CONSOLIDATE_IDLE_MINUTES").pipe(Config.withDefault(30)),
  webDistDir: Config.String("AGENTDESK_WEB_DIR").pipe(Config.option),
  otlpEndpoint: Config.String("OTEL_EXPORTER_OTLP_ENDPOINT").pipe(Config.option)
})

const loadOrCreateToken = (dataDir: string): string => {
  const file = join(dataDir, "token")
  if (existsSync(file)) return readFileSync(file, "utf8").trim()
  const token = randomBytes(32).toString("base64url")
  writeFileSync(file, token, { mode: 0o600 })
  return token
}

const detectWebDistDir = (): string | undefined => {
  const here = dirname(fileURLToPath(import.meta.url))
  const candidates = [resolve(here, "../../web/dist"), resolve(here, "../../../apps/web/dist")]
  return candidates.find((dir) => existsSync(join(dir, "index.html")))
}

export const loadConfig = Effect.fn("DaemonConfig.load")(function* (overrides: ConfigOverrides = {}) {
  const env = yield* EnvConfig
  const dataDir = overrides.dataDir ?? env.home
  const worktreesDir = overrides.worktreesDir ?? join(dataDir, "worktrees")
  yield* Effect.sync(() => {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 })
    try {
      chmodSync(dataDir, 0o700)
    } catch {
      /* best effort */
    }
    mkdirSync(worktreesDir, { recursive: true })
  })
  const token =
    overrides.token !== undefined
      ? Redacted.make(overrides.token)
      : Option.isSome(env.token)
        ? env.token.value
        : Redacted.make(yield* Effect.sync(() => loadOrCreateToken(dataDir)))
  const port = overrides.port ?? env.port
  const extraOrigins = env.allowedOrigins
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
  const webDistDir =
    "webDistDir" in overrides
      ? overrides.webDistDir
      : Option.isSome(env.webDistDir)
        ? env.webDistDir.value
        : yield* Effect.sync(detectWebDistDir)

  return {
    version: VERSION,
    dataDir,
    dbPath: overrides.dbPath ?? join(dataDir, "agentdesk.db"),
    worktreesDir,
    host: "127.0.0.1",
    port,
    token,
    allowedOrigins: overrides.allowedOrigins ?? [
      "http://localhost:5173",
      "http://127.0.0.1:5173",
      `http://127.0.0.1:${port}`,
      `http://localhost:${port}`,
      ...extraOrigins
    ],
    persistent: overrides.persistent ?? env.persistent === "1",
    sandboxPrefix: "sandboxPrefix" in overrides ? overrides.sandboxPrefix : parseSandbox(Option.getOrUndefined(env.sandbox)),
    retentionDays: overrides.retentionDays ?? env.retentionDays,
    consolidateAfterDigests: overrides.consolidateAfterDigests ?? env.consolidateAfterDigests,
    consolidateIdleMinutes: overrides.consolidateIdleMinutes ?? env.consolidateIdleMinutes,
    webDistDir,
    logFile: "logFile" in overrides ? overrides.logFile : join(dataDir, "daemon.log"),
    otlpEndpoint: "otlpEndpoint" in overrides ? overrides.otlpEndpoint : Option.getOrUndefined(env.otlpEndpoint)
  } satisfies DaemonConfigShape
})

export const DaemonConfigLive = (config: DaemonConfigShape) => Layer.succeed(DaemonConfig, config)
