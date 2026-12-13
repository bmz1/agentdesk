import { Intakes } from "../services/intakes"
import { existsSync, readFileSync, statSync } from "node:fs"
import { extname, resolve, sep } from "node:path"
import {
  CreateIntakeBody,
  AttachSessionBody,
  HookIngestBody,
  TriggerStewardBody,
  CreateNodeBody,
  UpdateNodeBody,
  CreateEdgeBody,
  DecideNodeBody,
  ForkNodeBody,
  LaunchNodeBody,
  CreateResearchBody,
  CreateSourceBody,
  RetireResearchBody,
  BriefOpsBody,
  CreateProjectBody,
  UpdateHarnessSettingsBody,
  UpdateProjectBody
} from "@agentdesk/contracts"
import { observedSessions, stewardRuns } from "@agentdesk/db"
import { redactSecrets } from "@agentdesk/harness-core"
import { count, eq, inArray } from "drizzle-orm"
import { Effect, Stream } from "effect"
import { Hono } from "hono"
import { DaemonConfig, type DaemonConfigShape } from "../config"
import type { AppRuntime } from "../runtime"
import { Observer } from "../services/observer"
import { Steward } from "../services/steward"
import { Beads } from "../services/beads"
import { Graph } from "../services/graph"
import { Timeline } from "../services/timeline"
import { Research } from "../services/research"
import { Memory } from "../services/memory"
import { Sources } from "../services/sources"
import { Variants } from "../services/variants"
import { ContextCompiler } from "../services/context-compiler"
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
  app.post("/projects", (c) => respond(c, body(c, CreateProjectBody).pipe(Effect.flatMap((b) => Intakes.use((i) => i.register(b)))), 201))
  app.get("/projects/for-cwd", (c) =>
    respond(
      c,
      Projects.use((p) => p.forCwd(c.req.query("cwd") ?? "").pipe(Effect.map((project) => ({ project: project ?? null }))))
    )
  )
  app.get("/projects/:id", (c) =>
    respond(
      c,
      Projects.use((p) => p.get(id(c)))
    )
  )
  app.get("/projects/:id/intakes", (c) =>
    respond(
      c,
      Intakes.use((i) => i.list(id(c)))
    )
  )
  app.post("/projects/:id/intakes", (c) =>
    respond(c, body(c, CreateIntakeBody).pipe(Effect.flatMap((b) => Intakes.use((i) => i.create(id(c), b)))), 202)
  )
  app.post("/projects/:id/intakes/:intakeId/assemble", (c) =>
    respond(
      c,
      Intakes.use((i) => i.assemble(id(c), c.req.param("intakeId"))),
      202
    )
  )
  const refresh = (id: string) => Effect.tap(() => ContextCompiler.use((s) => s.refresh(id)))
  const source = (c: { req: { param: (k: string) => string } }) => decodeURIComponent(c.req.param("sourceId"))
  app.get("/projects/:id/sources", (c) =>
    respond(
      c,
      Sources.use((s) => s.list(id(c)))
    )
  )
  app.post("/projects/:id/sources", (c) =>
    respond(
      c,
      body(c, CreateSourceBody).pipe(
        Effect.flatMap((b) => Sources.use((s) => s.pin(id(c), b))),
        refresh(id(c))
      ),
      201
    )
  )
  app.get("/projects/:id/sources/:sourceId", (c) =>
    respond(
      c,
      Sources.use((s) => s.get(id(c), source(c)))
    )
  )
  app.post("/projects/:id/sources/:sourceId/ack", (c) =>
    respond(c, Sources.use((s) => s.acknowledge(id(c), source(c))).pipe(refresh(id(c))))
  )
  app.delete("/projects/:id/sources/:sourceId", (c) => respond(c, Sources.use((s) => s.remove(id(c), source(c))).pipe(refresh(id(c)))))
  app.patch("/projects/:id", (c) =>
    respond(
      c,
      body(c, UpdateProjectBody).pipe(
        Effect.flatMap((b) => Projects.use((p) => p.update(id(c), b))),
        refresh(id(c))
      )
    )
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

  app.get("/projects/:id/graph", (c) =>
    respond(
      c,
      Graph.use((g) => g.get(id(c)))
    )
  )
  app.get("/projects/:id/nodes", (c) =>
    respond(
      c,
      Graph.use((g) => g.get(id(c)).pipe(Effect.map((x) => x.nodes)))
    )
  )
  app.post("/projects/:id/nodes", (c) =>
    respond(
      c,
      body(c, CreateNodeBody).pipe(
        Effect.flatMap((b) => Graph.use((g) => g.create(id(c), b))),
        refresh(id(c))
      ),
      201
    )
  )
  app.patch("/projects/:id/nodes/:nodeId", (c) =>
    respond(
      c,
      body(c, UpdateNodeBody).pipe(
        Effect.flatMap((b) => Graph.use((g) => g.update(id(c), c.req.param("nodeId"), b))),
        refresh(id(c))
      )
    )
  )
  app.delete("/projects/:id/nodes/:nodeId", (c) =>
    respond(c, Graph.use((g) => g.remove(id(c), c.req.param("nodeId"))).pipe(refresh(id(c))))
  )
  const nodeRef = (c: { req: { param: (k: string) => string } }) => decodeURIComponent(c.req.param("nodeId"))
  app.post("/projects/:id/nodes/:nodeId/fork", (c) =>
    respond(c, body(c, ForkNodeBody).pipe(Effect.flatMap((b) => Variants.use((v) => v.fork(id(c), nodeRef(c), b)))), 201)
  )
  app.post("/projects/:id/nodes/:nodeId/decide", (c) =>
    respond(
      c,
      body(c, DecideNodeBody).pipe(
        Effect.flatMap((b) => Variants.use((v) => v.decide(id(c), nodeRef(c), b))),
        refresh(id(c))
      )
    )
  )
  app.post("/projects/:id/nodes/:nodeId/launch", (c) =>
    respond(c, body(c, LaunchNodeBody).pipe(Effect.flatMap((b) => Variants.use((v) => v.launch(id(c), nodeRef(c), b.harness)))))
  )
  app.get("/projects/:id/beads", (c) =>
    respond(
      c,
      Beads.use((b) => b.status(id(c)))
    )
  )
  app.post("/projects/:id/beads/sync", (c) => respond(c, Beads.use((b) => b.sync(id(c))).pipe(refresh(id(c)))))
  app.get("/projects/:id/comparisons", (c) =>
    respond(
      c,
      Variants.use((v) => v.comparisons(id(c)))
    )
  )
  app.post("/projects/:id/edges", (c) =>
    respond(
      c,
      body(c, CreateEdgeBody).pipe(
        Effect.flatMap((b) => Graph.use((g) => g.addEdge(id(c), b))),
        refresh(id(c))
      ),
      201
    )
  )
  app.delete("/projects/:id/edges", (c) =>
    respond(
      c,
      body(c, CreateEdgeBody).pipe(
        Effect.flatMap((b) => Graph.use((g) => g.removeEdge(id(c), b))),
        refresh(id(c))
      )
    )
  )
  app.get("/projects/:id/research", (c) =>
    respond(
      c,
      Research.use((s) => s.list(id(c), c.req.query("q"), c.req.query("history") === "1"))
    )
  )
  app.post("/projects/:id/research", (c) =>
    respond(
      c,
      body(c, CreateResearchBody).pipe(
        Effect.flatMap((b) => Research.use((s) => s.save(id(c), b))),
        refresh(id(c))
      ),
      201
    )
  )
  app.put("/projects/:id/research/:itemId", (c) =>
    respond(
      c,
      body(c, CreateResearchBody).pipe(
        Effect.flatMap((b) => Research.use((s) => s.revise(id(c), c.req.param("itemId"), b))),
        refresh(id(c))
      )
    )
  )
  app.post("/projects/:id/research/:itemId/retire", (c) =>
    respond(
      c,
      body(c, RetireResearchBody).pipe(
        Effect.flatMap((b) => Research.use((s) => s.retire(id(c), c.req.param("itemId"), b.reason))),
        refresh(id(c))
      )
    )
  )
  app.get("/projects/:id/brief", (c) =>
    respond(
      c,
      Memory.use((s) => s.brief(id(c), c.req.query("all") === "1"))
    )
  )
  app.post("/projects/:id/brief", (c) =>
    respond(
      c,
      body(c, BriefOpsBody).pipe(
        Effect.flatMap((b) => Memory.use((s) => s.editBrief(id(c), b.ops))),
        refresh(id(c))
      )
    )
  )
  app.get("/projects/:id/memory/:ref", (c) =>
    respond(
      c,
      Memory.use((s) => s.get(id(c), decodeURIComponent(c.req.param("ref"))))
    )
  )
  app.delete("/projects/:id/research/:itemId", (c) =>
    respond(c, Research.use((s) => s.remove(id(c), c.req.param("itemId"))).pipe(refresh(id(c))))
  )
  app.get("/projects/:id/timeline", (c) =>
    respond(
      c,
      Timeline.use((s) => s.list(id(c), c.req.query()))
    )
  )
  app.get("/projects/:id/context", (c) =>
    respond(
      c,
      ContextCompiler.use((s) => s.preview(id(c), c.req.query("nodeId"), c.req.query("cwd")))
    )
  )
  app.post("/projects/:id/context/compile", (c) =>
    respond(
      c,
      ContextCompiler.use((s) => s.compileForProject(id(c)))
    )
  )

  app.post("/hooks/ingest", (c) => respond(c, body(c, HookIngestBody).pipe(Effect.flatMap((b) => Observer.use((s) => s.ingest(b)))), 202))
  app.get("/projects/:id/sessions", (c) =>
    respond(
      c,
      Observer.use((s) => s.list(id(c)))
    )
  )
  app.patch("/projects/:id/sessions/:sessionId", (c) =>
    respond(
      c,
      body(c, AttachSessionBody).pipe(Effect.flatMap((b) => Observer.use((s) => s.attach(id(c), c.req.param("sessionId"), b.nodeId))))
    )
  )
  app.get("/projects/:id/steward", (c) =>
    respond(
      c,
      Steward.use((s) => s.list(id(c)))
    )
  )
  app.post("/projects/:id/steward", (c) =>
    respond(
      c,
      body(c, TriggerStewardBody).pipe(
        Effect.flatMap((b) => Steward.use((s) => s.trigger(id(c), b, c.req.query("trigger") === "cli" ? "cli" : "manual")))
      )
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
