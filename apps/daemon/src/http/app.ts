import { existsSync, readFileSync, statSync } from "node:fs"
import { extname, resolve, sep } from "node:path"
import { CreateProjectBody, UpdateHarnessSettingsBody, UpdateProjectBody } from "@agentdesk/contracts"
import { observedSessions, stewardRuns } from "@agentdesk/db"
import { redactSecrets } from "@agentdesk/harness-core"
import { count, eq, inArray } from "drizzle-orm"
import { Effect, Stream } from "effect"
import { Hono } from "hono"
import { DaemonConfig, type DaemonConfigShape } from "../config"
import type { AppRuntime } from "../runtime"
import { Database } from "../services/database"
import { HarnessSettings } from "../services/harness-settings"
import { Harnesses } from "../services/harnesses"
import { Limits } from "../services/limits"
import { Notices } from "../services/notices"
import { Projects } from "../services/projects"
import { Workspaces } from "../services/workspaces"
import { body, makeResponder } from "./respond"
import { securityMiddleware } from "./security"
import { sseFromStream } from "./sse"

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
  ".map": "application/json; charset=utf-8"
}

const serveStaticFile = (root: string, relPath: string) => {
  const base = resolve(root)
  const target = resolve(base, relPath.replace(/^\/+/, ""))
  if (target !== base && !target.startsWith(base + sep)) return undefined
  if (!existsSync(target) || !statSync(target).isFile()) return undefined
  const bytes = readFileSync(target)
  const contentType = MIME[extname(target).toLowerCase()] ?? "application/octet-stream"
  return { bytes, contentType }
}

/**
 * Thin Hono transport. Every API handler runs a single Effect on the daemon's
 * ManagedRuntime; static Companion Lens assets are served directly from `webDistDir`.
 */
export const makeApp = (runtime: AppRuntime, config: DaemonConfigShape) => {
  const app = new Hono()
  const respond = makeResponder(runtime)
  const startedAt = new Date().toISOString()
  const id = (c: { req: { param: (k: string) => string } }) => c.req.param("id")

  app.use("*", securityMiddleware(config))
  app.get("/health", (c) => c.json({ ok: true, version: config.version }))

  app.get("/info", (c) =>
    respond(
      c,
      Effect.gen(function* () {
        const cfg = yield* DaemonConfig
        const { use } = yield* Database
        const counts = yield* use((db) => ({
          activeStewardRuns:
            db
              .select({ n: count() })
              .from(stewardRuns)
              .where(inArray(stewardRuns.status, ["queued", "running"]))
              .get()?.n ?? 0,
          observedSessions: db.select({ n: count() }).from(observedSessions).where(eq(observedSessions.state, "active")).get()?.n ?? 0
        }))
        return {
          version: cfg.version,
          pid: process.pid,
          startedAt,
          dataDir: cfg.dataDir,
          persistent: cfg.persistent,
          activeStewardRuns: counts.activeStewardRuns,
          observedSessions: counts.observedSessions
        }
      })
    )
  )

  // ---- live invalidation notices -------------------------------------------------
  app.get("/events", (c) =>
    sseFromStream(c, runtime, Stream.unwrap(Notices.use((n) => Effect.succeed(n.stream))), (n) => ({
      event: "notice",
      data: JSON.stringify(n)
    }))
  )

  // ---- harnesses & settings ------------------------------------------------------
  app.get("/harnesses/detect", (c) =>
    respond(
      c,
      Harnesses.use((h) => h.detect(c.req.query("refresh") === "1"))
    )
  )
  app.get("/limits", (c) =>
    respond(
      c,
      Limits.use((l) => l.list)
    )
  )
  app.get("/settings/harnesses", (c) =>
    respond(
      c,
      HarnessSettings.use((s) => s.get)
    )
  )
  app.patch("/settings/harnesses", (c) =>
    respond(c, body(c, UpdateHarnessSettingsBody).pipe(Effect.flatMap((b) => HarnessSettings.use((s) => s.update(b)))))
  )

  // ---- projects ------------------------------------------------------------------
  app.get("/projects", (c) =>
    respond(
      c,
      Projects.use((p) => p.list)
    )
  )
  app.post("/projects", (c) => respond(c, body(c, CreateProjectBody).pipe(Effect.flatMap((b) => Projects.use((p) => p.create(b)))), 201))
  app.get("/projects/:id", (c) =>
    respond(
      c,
      Projects.use((p) => p.get(id(c)))
    )
  )
  app.patch("/projects/:id", (c) =>
    respond(c, body(c, UpdateProjectBody).pipe(Effect.flatMap((b) => Projects.use((p) => p.update(id(c), b)))))
  )
  app.delete("/projects/:id", (c) =>
    respond(
      c,
      Projects.use((p) => p.remove(id(c)))
    )
  )
  app.get("/projects/:id/workspaces", (c) =>
    respond(
      c,
      Workspaces.use((w) => w.listForProject(id(c)))
    )
  )

  // ---- workspaces ----------------------------------------------------------------
  app.get("/workspaces/:id/diff", (c) =>
    respond(
      c,
      Workspaces.use((w) => w.diff(id(c)).pipe(Effect.map((d) => ({ ...d, patch: redactSecrets(d.patch) }))))
    )
  )
  app.post("/workspaces/:id/cleanup", (c) =>
    respond(
      c,
      Workspaces.use((w) => w.cleanup(id(c), c.req.query("force") === "1"))
    )
  )

  // ---- static companion lens bundle ----------------------------------------------
  if (config.webDistDir) {
    const dist = config.webDistDir
    const send = (c: { body: (b: Uint8Array<ArrayBuffer>, s: 200, h: Record<string, string>) => Response }, rel: string) => {
      const file = serveStaticFile(dist, rel)
      if (!file) return undefined
      return c.body(file.bytes as Uint8Array<ArrayBuffer>, 200, {
        "content-type": file.contentType,
        "cache-control": rel.startsWith("assets/") ? "public, max-age=31536000, immutable" : "no-store",
        "x-content-type-options": "nosniff"
      })
    }
    app.get("/", (c) => send(c, "index.html") ?? c.text("Companion UI not built", 404))
    app.get("/index.html", (c) => send(c, "index.html") ?? c.text("Companion UI not built", 404))
    app.get("/assets/*", (c) => send(c, c.req.path.slice(1)) ?? c.notFound())
  }

  return app
}
