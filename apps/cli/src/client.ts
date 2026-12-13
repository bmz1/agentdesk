import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { Context, Effect, Layer, Stream } from "effect"
import { Exit, fail, type CliFailure } from "./errors"

/** The process the CLI runs in: environment variables and working directory. Tests swap it. */
export class CliEnv extends Context.Service<
  CliEnv,
  { readonly env: Record<string, string | undefined>; readonly cwd: string; readonly stdin?: string }
>()("agentdesk/CliEnv") {
  static readonly process = Layer.sync(CliEnv, () => ({ env: process.env, cwd: process.cwd() }))
}

export interface ConnectionShape {
  readonly url: string
  readonly token: string
}

export const dataDir = (env: Record<string, string | undefined>) => env.AGENTDESK_HOME ?? join(homedir(), ".agentdesk")

/** `AGENTDESK_URL` + `AGENTDESK_TOKEN` win; otherwise the daemon's own discovery file. */
export const discover = (env: Record<string, string | undefined>): Effect.Effect<ConnectionShape, CliFailure> =>
  Effect.suspend(() => {
    if (env.AGENTDESK_URL && env.AGENTDESK_TOKEN) return Effect.succeed({ url: env.AGENTDESK_URL, token: env.AGENTDESK_TOKEN })
    const file = join(dataDir(env), "daemon.json")
    if (!existsSync(file)) {
      return Effect.fail(fail(`No AgentDesk daemon found (${file} is missing). Start the app or \`bun run dev:daemon\`.`, Exit.unreachable))
    }
    try {
      const conn = JSON.parse(readFileSync(file, "utf8")) as Partial<ConnectionShape>
      if (!conn.url || !conn.token) throw new Error("incomplete")
      return Effect.succeed({ url: conn.url, token: conn.token })
    } catch {
      return Effect.fail(fail(`Unreadable daemon discovery file: ${file}`, Exit.unreachable))
    }
  })

/** Where the daemon listens and the bearer token it expects. Built only by commands that need it. */
export class Connection extends Context.Service<Connection, ConnectionShape>()("agentdesk/Connection") {
  static readonly layer = Layer.effect(
    Connection,
    Effect.gen(function* () {
      const { env } = yield* CliEnv
      return yield* discover(env)
    })
  )
}

export interface SseMessage {
  readonly event?: string
  readonly data: string
}

/** Incremental server-sent-events parser: feed it decoded text, get back complete messages. */
export const sseParser = () => {
  let buf = ""
  return (text: string): Array<SseMessage> => {
    buf += text.replace(/\r\n/g, "\n")
    const out: Array<SseMessage> = []
    let idx: number
    while ((idx = buf.indexOf("\n\n")) >= 0) {
      const raw = buf.slice(0, idx)
      buf = buf.slice(idx + 2)
      let event: string | undefined
      const data: Array<string> = []
      for (const line of raw.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim()
        else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""))
      }
      if (data.length && event !== "ready") out.push({ ...(event && { event }), data: data.join("\n") })
    }
    return out
  }
}

export interface DaemonShape {
  readonly get: <T>(path: string) => Effect.Effect<T, CliFailure>
  readonly post: <T>(path: string, body?: unknown) => Effect.Effect<T, CliFailure>
  /** Server-sent events as parsed messages; runs until the daemon closes it or the fiber is interrupted. */
  readonly stream: (path: string) => Stream.Stream<SseMessage, CliFailure>
}

/** HTTP client for the local daemon API. */
export class Daemon extends Context.Service<Daemon, DaemonShape>()("agentdesk/Daemon") {
  static readonly make = (conn: ConnectionShape, fetchImpl: typeof fetch = fetch): DaemonShape => {
    const unreachable = (e: unknown) => fail(`AgentDesk daemon unreachable at ${conn.url}: ${(e as Error).message}`, Exit.unreachable)

    const call = <T>(method: string, path: string, body?: unknown) =>
      Effect.gen(function* () {
        const res = yield* Effect.tryPromise({
          try: (signal) =>
            fetchImpl(conn.url + path, {
              method,
              headers: { authorization: `Bearer ${conn.token}`, "content-type": "application/json" },
              body: body === undefined ? undefined : JSON.stringify(body),
              signal
            }),
          catch: unreachable
        })
        const text = yield* Effect.tryPromise({ try: () => res.text(), catch: unreachable })
        const json = text ? (JSON.parse(text) as { message?: string }) : undefined
        if (res.status === 401)
          return yield* fail("The daemon rejected the token. Restart the app or check AGENTDESK_HOME.", Exit.unreachable)
        if (res.status === 404) return yield* fail(json?.message ?? `Not found: ${path}`, Exit.target)
        if (!res.ok) return yield* fail(json?.message ?? `${res.status} ${res.statusText}`, Exit.failed, json)
        return json as T
      })

    const stream = (path: string): Stream.Stream<SseMessage, CliFailure> =>
      Stream.unwrap(
        Effect.gen(function* () {
          const res = yield* Effect.tryPromise({
            try: () => fetchImpl(conn.url + path, { headers: { authorization: `Bearer ${conn.token}`, accept: "text/event-stream" } }),
            catch: unreachable
          })
          if (res.status === 404) return yield* fail(`Not found: ${path}`, Exit.target)
          const body = res.body
          if (!res.ok || !body) return yield* fail(`Event stream failed: ${res.status}`, Exit.failed)
          const parse = sseParser()
          return Stream.fromReadableStream({ evaluate: () => body, onError: unreachable }).pipe(
            Stream.decodeText(),
            Stream.flatMap((text) => Stream.fromIterable(parse(text)))
          )
        })
      )

    return { get: (path) => call("GET", path), post: (path, body) => call("POST", path, body ?? {}), stream }
  }

  static readonly layer = Layer.effect(
    Daemon,
    Effect.gen(function* () {
      return Daemon.make(yield* Connection)
    })
  ).pipe(Layer.provideMerge(Connection.layer))
}
