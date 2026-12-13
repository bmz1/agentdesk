import { Observer } from "./services/observer"
import { readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { AddressInfo } from "node:net"
import { stewardRuns } from "@agentdesk/db"
import { serve, type ServerType } from "@hono/node-server"
import { inArray } from "drizzle-orm"
import { Effect, Redacted } from "effect"
import { type ConfigOverrides, connectionFilePath, type ConnectionFile, type DaemonConfigShape, loadConfig } from "./config"
import { makeApp } from "./http/app"
import { type AppLayerOptions, type AppRuntime, makeRuntime } from "./runtime"
import { Database } from "./services/database"
import { nowIso } from "./util"

export interface RunningDaemon {
  readonly url: string
  readonly config: DaemonConfigShape
  readonly runtime: AppRuntime
  readonly stop: () => Promise<void>
}

export interface StartDaemonOptions extends AppLayerOptions {
  readonly config?: ConfigOverrides
  /** Write ~/.agentdesk/daemon.json so the CLI and browser helper can discover us. */
  readonly writeConnectionFile?: boolean
}

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM"
  }
}

export const acquireInstanceLock = (dataDir: string) => {
  const file = join(dataDir, "daemon.lock")
  try {
    writeFileSync(file, String(process.pid), { flag: "wx", mode: 0o600 })
  } catch {
    const pid = Number(readFileSync(file, "utf8").trim())
    if (pid && pid !== process.pid && isAlive(pid)) {
      throw new Error(`Another AgentDesk daemon (pid ${pid}) is already using ${dataDir}`)
    }
    writeFileSync(file, String(process.pid), { mode: 0o600 })
  }
  return () => rmSync(file, { force: true })
}

export const startDaemon = async (options: StartDaemonOptions = {}): Promise<RunningDaemon> => {
  const config = await Effect.runPromise(loadConfig(options.config))
  const releaseLock = acquireInstanceLock(config.dataDir)
  const runtime = makeRuntime(config, options)
  try {
    const interrupted = await runtime.runPromise(
      Effect.gen(function* () {
        const { use } = yield* Database
        yield* Observer.use((o) => o.startPolling)
        const finishedAt = yield* nowIso
        return yield* use(
          (db) =>
            db
              .update(stewardRuns)
              .set({ status: "cancelled", error: "Daemon restarted", finishedAt })
              .where(inArray(stewardRuns.status, ["queued", "running"]))
              .run().changes
        )
      }).pipe(Effect.withSpan("Daemon.startup"))
    )
    if (interrupted > 0) console.log(`[agentdesk] cancelled ${interrupted} interrupted steward run(s)`)
  } catch (e) {
    await runtime.dispose()
    releaseLock()
    throw e
  }

  const app = makeApp(runtime, config)
  const server: ServerType = await new Promise((resolve) => {
    const s = serve({ fetch: app.fetch, hostname: config.host, port: config.port }, () => resolve(s))
  })
  const port = (server.address() as AddressInfo).port
  const url = `http://${config.host}:${port}`
  const connFile = connectionFilePath(config.dataDir)
  if (options.writeConnectionFile) {
    const conn: ConnectionFile = { url, token: Redacted.value(config.token), pid: process.pid, version: config.version }
    writeFileSync(connFile, JSON.stringify(conn, null, 2), { mode: 0o600 })
  }

  let stopped = false
  const stop = async () => {
    if (stopped) return
    stopped = true
    await new Promise<void>((resolve) => {
      server.close(() => resolve())
      ;(server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.()
    })
    await runtime.dispose()
    if (options.writeConnectionFile) rmSync(connFile, { force: true })
    releaseLock()
  }
  return { url, config: { ...config, port }, runtime, stop }
}
