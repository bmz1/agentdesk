import { spawn } from "node:child_process"
import { readFileSync } from "node:fs"
import { basename } from "node:path"
import { harnesses, hook, installHooks, repoRoot } from "./hooks"
import type {
  ChangeNotice,
  Citation,
  ProjectIntake,
  Project,
  CompiledContext,
  MemoryRecord,
  Comparison,
  LaunchPlan,
  ProjectNode,
  Workspace,
  PinnedSource,
  ResearchItem,
  TimelineEvent,
  StewardRun,
  BeadsSyncResult
} from "@agentdesk/contracts"
import { shortRef } from "@agentdesk/contracts"
import { Cause, Console, Effect, Option, Stream } from "effect"
import { Argument, CliError, Command, Flag } from "effect/cli"
import pkg from "../package.json" with { type: "json" }
import { CliEnv, Connection, Daemon } from "./client"
import { CliFailure, Exit, fail } from "./errors"
import { serveMcp } from "./mcp"
import { INSTRUCTIONS, installSkill, SKILL_FILE, skillStatus } from "./skill"

/** Run a command attached to this terminal and resolve with its exit code. */
const runInherited = (command: string, args: ReadonlyArray<string>, cwd: string, env: Record<string, string | undefined>) =>
  new Promise<number>((resolve) => {
    const child = spawn(command, args, { cwd, env, stdio: "inherit" })
    child.once("error", () => resolve(127))
    child.once("exit", (code, signal) => resolve(code ?? (signal ? 128 : 1)))
  })

const json = Flag.Boolean("json").pipe(Flag.withDescription("Machine-readable output"), Flag.withDefault(false))

const root = Command.make("agentdesk").pipe(
  Command.withSharedFlags({ json }),
  Command.withDescription(
    "Local AgentDesk companion.\n\nExit codes: 0 ok, 1 failed, 2 usage, 3 target missing/ambiguous, 4 daemon unreachable, 130 interrupted"
  )
)

/** Prints `data` as one JSON line under --json, otherwise the human lines. */
const emit = (data: unknown, human: () => ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const { json } = yield* root
    yield* Console.log(json ? JSON.stringify(data) : human().join("\n"))
  })

const pad = (s: string, n: number) => (s.length >= n ? s.slice(0, n) : s + " ".repeat(n - s.length))

const ambiguous = (kind: string, query: string, matches: ReadonlyArray<string>) =>
  fail(`"${query}" matches ${matches.length} ${kind}s:\n  ${matches.join("\n  ")}`, Exit.target, { matches })

/**
 * Find one item by full id, then by an extra key (project key), then by a unique id prefix
 * of at least 4 characters. Ambiguity changes nothing and exits 3.
 */
export const resolveOne = <T extends { id: string }>(
  kind: string,
  query: string,
  items: ReadonlyArray<T>,
  key?: (item: T) => string | undefined
): Effect.Effect<T, CliFailure> => {
  const exact = items.find((i) => i.id === query)
  if (exact) return Effect.succeed(exact)
  const keyed = key ? items.filter((i) => key(i)?.toLowerCase() === query.toLowerCase()) : []
  if (keyed.length === 1) return Effect.succeed(keyed[0]!)
  if (keyed.length > 1)
    return Effect.fail(
      ambiguous(
        kind,
        query,
        keyed.map((i) => i.id)
      )
    )
  const prefixed = query.length >= 4 ? items.filter((i) => i.id.startsWith(query)) : []
  if (prefixed.length === 1) return Effect.succeed(prefixed[0]!)
  if (prefixed.length > 1)
    return Effect.fail(
      ambiguous(
        kind,
        query,
        prefixed.map((i) => i.id)
      )
    )
  return Effect.fail(fail(`No ${kind} matches "${query}"`, Exit.target))
}

export const uiUrl = (conn: { readonly url: string; readonly token: string }) => {
  const url = new URL(conn.url)
  url.searchParams.set("token", conn.token)
  return url.toString()
}

const status = Command.make("status", {}, () =>
  Effect.gen(function* () {
    const info = yield* (yield* Daemon).get<Record<string, unknown>>("/info")
    yield* emit(info, () => Object.entries(info).map(([k, v]) => `${pad(k, 18)} ${String(v)}`))
  })
).pipe(Command.withDescription("Daemon info"), Command.provide(Daemon.layer))

const projects = Command.make("projects", {}, () =>
  Effect.gen(function* () {
    const list = yield* (yield* Daemon).get<ReadonlyArray<Project>>("/projects")
    yield* emit(list, () => list.map((p) => `${pad(p.id, 36)}  ${pad(p.key, 6)}  ${pad(p.name, 24)}  ${p.repoPath}`))
  })
).pipe(Command.withDescription("List registered projects"), Command.provide(Daemon.layer))

const ui = Command.make("ui", {}, () =>
  Effect.gen(function* () {
    const url = uiUrl(yield* Connection)
    yield* emit({ url }, () => [url])
  })
).pipe(Command.withDescription("Print the local Companion Lens URL"), Command.provide(Connection.layer))

const events = Command.make("events", {}, () =>
  Effect.gen(function* () {
    const daemon = yield* Daemon
    yield* daemon.stream("/events").pipe(
      Stream.runForEach((msg) => {
        if (msg.event === "ready" || !msg.data) return Effect.void
        return Console.log(JSON.stringify(JSON.parse(msg.data) as ChangeNotice))
      })
    )
  })
).pipe(Command.withDescription("Stream daemon change notices as NDJSON"), Command.provide(Daemon.layer))

const dir = Flag.String("dir").pipe(Flag.withDescription("Skills directory (default: ./.claude/skills)"), Flag.optional)
const skillOptions = (d: Option.Option<string>) =>
  Effect.gen(function* () {
    const { cwd } = yield* CliEnv
    return { dir: Option.getOrUndefined(d), cwd }
  })

const skillShow = Command.make("show", {}, () => Console.log(SKILL_FILE.trimEnd())).pipe(Command.withDescription("Print the skill file"))

const skillStatusCmd = Command.make("status", { dir }, ({ dir }) =>
  Effect.gen(function* () {
    const s = skillStatus(yield* skillOptions(dir))
    yield* emit(s, () => [`${s.installed ? (s.current ? "installed" : "outdated") : "not installed"}  ${s.path}`])
  })
).pipe(Command.withDescription("Whether the project-local skill is installed and current"))

const skillSetup = Command.make("setup", { dir }, ({ dir }) =>
  Effect.gen(function* () {
    const r = installSkill(yield* skillOptions(dir))
    yield* emit(r, () => [`${r.changed ? "installed" : "already current"}  ${r.path}`])
  })
).pipe(Command.withDescription("Install the project-local Claude Code skill"))

const skill = Command.make("skill", {}, () => Console.log(INSTRUCTIONS.trimEnd())).pipe(
  Command.withDescription("Print instructions for coding harnesses"),
  Command.withSubcommands([skillShow, skillStatusCmd, skillSetup])
)

const lookup = (cwd: string) =>
  Daemon.use((d) =>
    d.get<{ project: Project | null }>("/projects/for-cwd?cwd=" + encodeURIComponent(cwd)).pipe(Effect.map((x) => x.project))
  )
const current = Effect.gen(function* () {
  const { cwd } = yield* CliEnv
  const project = yield* lookup(cwd)
  if (!project) return yield* fail("No project here. Run agentdesk init.", Exit.target)
  return { base: "/projects/" + project.id, d: yield* Daemon, cwd }
})

const init = Command.make("init", { harness: Flag.Literals("harness", harnesses).pipe(Flag.withDefault("all")) }, ({ harness }) =>
  Effect.gen(function* () {
    const { cwd } = yield* CliEnv
    const d = yield* Daemon
    const root = yield* Effect.try({ try: () => repoRoot(cwd), catch: () => fail("Run init inside a Git repository", Exit.target) })
    const project =
      (yield* lookup(root)) ??
      (yield* d.post<Project>("/projects", {
        name: basename(root),
        repoPath: root,
        defaultHarness: harness === "all" ? undefined : harness
      }))
    const files = yield* Effect.try({ try: () => installHooks(root, harness), catch: (e) => fail(String(e), Exit.failed) })
    yield* d.post("/projects/" + project.id + "/context/compile")
    yield* emit({ project, files }, () => ["Initialized " + project.name + " in " + root, ...files, ".agentdesk/context.md"])
  })
).pipe(Command.withDescription("Register this repository and install project-local hooks"), Command.provide(Daemon.layer))

const hookCmd = Command.make("hook", { harness: Argument.String("harness"), event: Argument.String("event") }, ({ harness, event }) =>
  hook(harness, event)
).pipe(Command.withDescription("Forward a local harness event"))
const brief = Command.make("brief", {}, () =>
  Effect.gen(function* () {
    const { d, base, cwd } = yield* current
    const ctx = yield* d.get<CompiledContext>(base + "/context?cwd=" + encodeURIComponent(cwd))
    yield* emit(ctx, () => [ctx.content.trimEnd()])
  })
).pipe(Command.withDescription("Show the current worktree brief"), Command.provide(Daemon.layer))
const citation = (c: Citation) => c.ref + (c.symbol ? " " + c.symbol : "")
const research = Command.make(
  "research",
  {
    query: Argument.String("query").pipe(Argument.optional),
    history: Flag.Boolean("history").pipe(Flag.withDescription("Include superseded and retired findings"), Flag.withDefault(false))
  },
  ({ query, history }) =>
    Effect.gen(function* () {
      const { d, base } = yield* current
      const q = encodeURIComponent(Option.getOrElse(query, () => ""))
      const rows = yield* d.get<ResearchItem[]>(base + "/research?q=" + q + (history ? "&history=1" : ""))
      yield* emit(rows, () =>
        rows.map(
          (r) =>
            "[" +
            r.ref +
            "] " +
            (r.invalidatedAt ? (r.supersededBy ? "[superseded] " : "[retired] ") : r.stale ? "[stale] " : "") +
            r.finding +
            " (" +
            r.citations.map(citation).join(", ") +
            ")"
        )
      )
    })
).pipe(Command.withDescription("Search cited findings"), Command.provide(Daemon.layer))
const show = Command.make("show", { ref: Argument.String("ref") }, ({ ref }) =>
  Effect.gen(function* () {
    const { d, base } = yield* current
    const record = yield* d.get<MemoryRecord>(base + "/memory/" + encodeURIComponent(ref))
    yield* emit(record, () => {
      const events = record.timeline.slice(0, 8).map((e) => "  " + e.at.slice(0, 16) + " " + e.kind + " · " + e.title)
      if (record.kind === "brief") {
        const b = record.item
        return [
          "[" + b.ref + "] " + b.text,
          "helpful " +
            b.helpful +
            " · harmful " +
            b.harmful +
            (b.removedAt ? " · removed " + b.removedAt + " (" + b.removedReason + ")" : ""),
          ...(events.length ? ["History:", ...events] : [])
        ]
      }
      if (record.kind === "node") {
        const n = record.item
        return [
          n.kind + " · " + n.status + " · " + n.title,
          ...(n.summary ? [n.summary] : []),
          ...(n.outcomeReason ? ["Outcome: " + n.outcomeReason] : []),
          ...(n.branch ? ["Branch: " + n.branch + (n.headCommit ? " @ " + n.headCommit.slice(0, 8) : "")] : []),
          ...(record.research.length ? ["Research:", ...record.research.map((r) => "  [" + r.ref + "] " + r.finding)] : []),
          ...(events.length ? ["Timeline:", ...events] : [])
        ]
      }
      const r = record.item
      return [
        "[" + r.ref + "] " + r.title + (r.stale ? " [stale]" : ""),
        r.finding,
        "Citations:",
        ...r.citations.map((c) => "  " + c.kind + " " + citation(c) + (c.excerpt ? " — " + c.excerpt : "")),
        "Valid from " + r.validFrom + (r.invalidatedAt ? " until " + r.invalidatedAt + " (" + r.invalidationReason + ")" : ""),
        ...(record.history.length > 1
          ? [
              "Versions:",
              ...record.history.map(
                (h) =>
                  "  [" +
                  h.ref +
                  "] " +
                  h.validFrom.slice(0, 10) +
                  (h.invalidatedAt ? "–" + h.invalidatedAt.slice(0, 10) : "–now") +
                  " " +
                  h.finding
              )
            ]
          : []),
        ...(events.length ? ["Timeline:", ...events] : [])
      ]
    })
  })
).pipe(Command.withDescription("Open one memory item by ref (r:…, b:… or n:…) with citations and history"), Command.provide(Daemon.layer))
const timeline = Command.make(
  "timeline",
  {
    limit: Flag.Int("limit").pipe(Flag.withDefault(20)),
    all: Flag.Boolean("all").pipe(Flag.withDescription("Include events collapsed into summaries"), Flag.withDefault(false))
  },
  ({ limit, all }) =>
    Effect.gen(function* () {
      const { d, base } = yield* current
      const rows = yield* d.get<TimelineEvent[]>(base + "/timeline?limit=" + limit + (all ? "&all=1" : ""))
      yield* emit(rows, () => rows.map((e) => e.at + " " + e.actor + " · " + e.title + " " + e.detail))
    })
).pipe(Command.withDescription("List recent project events"), Command.provide(Daemon.layer))
const note = Command.make(
  "note",
  {
    finding: Argument.String("finding"),
    cite: Flag.String("cite"),
    supersedes: Flag.String("supersedes").pipe(Flag.withDescription("Ref of a finding this one replaces (r:…)"), Flag.optional)
  },
  ({ finding, cite, supersedes }) =>
    Effect.gen(function* () {
      if (!finding.trim() || !cite.trim()) return yield* fail("Supply a finding and --cite reference", Exit.usage)
      const { d, base } = yield* current
      const kind = /^https?:\/\//.test(cite)
        ? "url"
        : /^[a-f0-9]{7,40}$/i.test(cite)
          ? "commit"
          : cite.startsWith("session:")
            ? "session"
            : cite.startsWith("source:")
              ? "source"
              : "file"
      const row = yield* d.post<ResearchItem>(base + "/research", {
        finding,
        title: finding.slice(0, 90),
        citations: [{ kind, ref: cite }],
        supersedes: Option.isSome(supersedes) ? [supersedes.value] : undefined
      })
      yield* emit(row, () => ["Recorded " + row.ref])
    })
).pipe(Command.withDescription("Save a cited finding"), Command.provide(Daemon.layer))
const intake = Command.make("intake", { context: Argument.String("context").pipe(Argument.optional) }, ({ context }) =>
  Effect.gen(function* () {
    const { stdin } = yield* CliEnv
    const rawInput = Option.getOrElse(context, () => stdin ?? (process.stdin.isTTY ? "" : readFileSync(0, "utf8")))
    if (!rawInput.trim()) return yield* fail("Pass project context or pipe it to agentdesk intake", Exit.usage)
    const { d, base } = yield* current
    const row = yield* d.post<ProjectIntake>(base + "/intakes", { rawInput })
    yield* emit(row, () => ["Saved intake " + row.id + " · " + row.status])
  })
).pipe(Command.withDescription("Assemble context from notes and references, including piped input"), Command.provide(Daemon.layer))

const sync = Command.make("sync", {}, () =>
  Effect.gen(function* () {
    const { d, base } = yield* current
    const trigger = (job: string) => d.post<StewardRun[]>(base + "/steward?trigger=cli", { job })
    const runs = [...(yield* trigger("digest")), ...(yield* trigger("reconcile"))]
    // Reconcile already exchanged tasks with Beads; this reports the final state.
    const beads = yield* d.post<BeadsSyncResult>(base + "/beads/sync", {})
    yield* emit({ runs, beads }, () => [
      ...runs.map((r) => r.job + " " + r.status + " · " + r.mutationsCount + " changes"),
      beads.status.available
        ? "beads (" +
          beads.status.binary!.split("/").pop() +
          ") · " +
          (beads.created + beads.updated + beads.removed + beads.edges) +
          " changes"
        : "beads off · " + beads.status.reason
    ])
  })
).pipe(Command.withDescription("Digest new activity, reconcile with Git and sync Beads tasks"), Command.provide(Daemon.layer))

const sourceKinds = ["jira", "confluence", "slack", "github", "linear", "url"] as const
const inferKind = (ref: string): (typeof sourceKinds)[number] =>
  /^https?:\/\//.test(ref)
    ? /github\.com/.test(ref)
      ? "github"
      : /slack\.com/.test(ref)
        ? "slack"
        : /linear\.app/.test(ref)
          ? "linear"
          : /atlassian\.net\/wiki|confluence\./.test(ref)
            ? "confluence"
            : /atlassian\.net/.test(ref)
              ? "jira"
              : "url"
    : /^[A-Z][A-Z0-9_]+-\d+$/.test(ref)
      ? "jira"
      : "url"
const sourceLine = (s: PinnedSource) =>
  pad(s.id.slice(0, 8), 8) +
  "  " +
  pad(s.kind, 10) +
  " " +
  (s.driftDetected ? "[drift] " : "") +
  (s.kind === "note" ? s.title : s.ref + (s.title !== s.ref ? " · " + s.title : "")) +
  (s.lastSyncedAt ? "" : s.kind === "note" ? "" : " (reference only)")

const pin = Command.make(
  "pin",
  {
    ref: Argument.String("ref").pipe(Argument.optional),
    kind: Flag.Literals("kind", sourceKinds).pipe(Flag.optional),
    note: Flag.String("note").pipe(Flag.withDescription("Pin pasted text instead of a reference"), Flag.optional),
    title: Flag.String("title").pipe(Flag.optional)
  },
  ({ ref, kind, note, title }) =>
    Effect.gen(function* () {
      if (Option.isSome(ref) === Option.isSome(note)) return yield* fail('Pass a reference or --note "text"', Exit.usage)
      const { d, base } = yield* current
      const body = Option.isSome(note)
        ? { kind: "note", ref: "note", rawSnapshot: note.value, title: Option.getOrUndefined(title) }
        : {
            kind: Option.getOrElse(kind, () => inferKind(ref.pipe(Option.getOrThrow))),
            ref: Option.getOrThrow(ref),
            title: Option.getOrUndefined(title)
          }
      const row = yield* d.post<PinnedSource>(base + "/sources", body)
      yield* emit(row, () => ["Pinned " + sourceLine(row)])
    })
).pipe(Command.withDescription("Pin a Jira key, link or note as a project source"), Command.provide(Daemon.layer))

const source = Command.make(
  "source",
  {
    ref: Argument.String("ref").pipe(Argument.optional),
    ack: Flag.Boolean("ack").pipe(Flag.withDescription("Acknowledge detected drift"), Flag.withDefault(false))
  },
  ({ ref, ack }) =>
    Effect.gen(function* () {
      const { d, base } = yield* current
      if (Option.isNone(ref)) {
        const rows = yield* d.get<PinnedSource[]>(base + "/sources")
        return yield* emit(rows, () => (rows.length ? rows.map(sourceLine) : ["No pinned sources"]))
      }
      const path = base + "/sources/" + encodeURIComponent(ref.value)
      const row = ack ? yield* d.post<PinnedSource>(path + "/ack") : yield* d.get<PinnedSource>(path)
      yield* emit(row, () => [
        sourceLine(row),
        ...(row.driftSummary ? [(row.driftDetected ? "Drift: " : "Last drift (acknowledged): ") + row.driftSummary] : []),
        "Last synced: " + (row.lastSyncedAt ?? "never"),
        ...(row.summary ? ["", row.summary] : []),
        ...(row.rawSnapshot && row.rawSnapshot !== row.summary ? ["", row.rawSnapshot] : [])
      ])
    })
).pipe(Command.withDescription("List pinned sources, or show one (--ack clears its drift alert)"), Command.provide(Daemon.layer))

const refreshSources = Command.make("refresh", { refs: Argument.String("ref").pipe(Argument.variadic()) }, ({ refs }) =>
  Effect.gen(function* () {
    const { d, base } = yield* current
    const runs = yield* d.post<StewardRun[]>(base + "/steward?trigger=cli", {
      job: "refresh_sources",
      sourceRefs: refs.length ? refs : undefined
    })
    const drifted = (yield* d.get<PinnedSource[]>(base + "/sources")).filter((s) => s.driftDetected)
    yield* emit({ runs, drifted }, () => [
      ...runs.map((r) => r.job + " " + r.status + " · " + r.mutationsCount + " changes"),
      ...drifted.map((s) => "[drift] " + s.ref + ": " + (s.driftSummary ?? ""))
    ])
  })
).pipe(Command.withDescription("Re-read pinned sources through your harness and flag drift"), Command.provide(Daemon.layer))

const harnessFlag = Flag.Literals("harness", ["claude", "codex", "opencode", "antigravity"] as const).pipe(Flag.optional)
const node = Argument.String("node").pipe(Argument.withDescription("Node ref (n:…), id or id prefix"))
const nodePath = (base: string, ref: string) => base + "/nodes/" + encodeURIComponent(ref)
const quote = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : "'" + s.replaceAll("'", "'\\''") + "'")

const fork = Command.make(
  "fork",
  {
    node,
    title: Flag.String("title"),
    summary: Flag.String("summary").pipe(Flag.optional),
    from: Flag.String("from").pipe(Flag.withDescription("Base branch or commit (default: the source's base)"), Flag.optional),
    harness: harnessFlag
  },
  ({ node, title, summary, from, harness }) =>
    Effect.gen(function* () {
      const { d, base } = yield* current
      const r = yield* d.post<{ node: ProjectNode; workspace: Workspace }>(nodePath(base, node) + "/fork", {
        title,
        summary: Option.getOrUndefined(summary),
        from: Option.getOrUndefined(from),
        harness: Option.getOrUndefined(harness)
      })
      yield* emit(r, () => ["Forked " + shortRef("n", r.node.id) + " " + r.node.title, r.workspace.branch + "  " + r.workspace.path])
    })
).pipe(Command.withDescription("Fork a sibling variant into its own worktree from the same base"), Command.provide(Daemon.layer))

const decide = Command.make(
  "decide",
  {
    node,
    winner: Flag.Boolean("winner").pipe(Flag.withDefault(false)),
    park: Flag.String("park").pipe(Flag.withDescription("Park with a reason"), Flag.optional),
    deadEnd: Flag.String("dead-end").pipe(Flag.withDescription("Reject with a reason"), Flag.optional),
    reason: Flag.String("reason").pipe(Flag.optional)
  },
  ({ node, winner, park, deadEnd, reason }) =>
    Effect.gen(function* () {
      const chosen = [winner && "winner", Option.isSome(park) && "park", Option.isSome(deadEnd) && "dead_end"].filter(Boolean)
      if (chosen.length !== 1) return yield* fail('Pass exactly one of --winner, --park "<reason>" or --dead-end "<reason>"', Exit.usage)
      const { d, base } = yield* current
      const row = yield* d.post<ProjectNode>(nodePath(base, node) + "/decide", {
        outcome: chosen[0],
        reason: Option.getOrUndefined(Option.orElse(park, () => Option.orElse(deadEnd, () => reason)))
      })
      yield* emit(row, () => [row.title + " · " + row.status + (row.outcomeReason ? " · " + row.outcomeReason : "")])
    })
).pipe(Command.withDescription("Record a variant's outcome and why"), Command.provide(Daemon.layer))

const launch = Command.make(
  "launch",
  {
    node,
    harness: harnessFlag,
    printCmd: Flag.Boolean("print-cmd").pipe(Flag.withDescription("Print one shell line instead of running it"), Flag.withDefault(false)),
    terminal: Flag.String("terminal").pipe(
      Flag.withDescription("Shell template to open a terminal, with {cwd} and {cmd} (default: $AGENTDESK_TERMINAL, else this shell)"),
      Flag.optional
    )
  },
  ({ node, harness, printCmd, terminal }) =>
    Effect.gen(function* () {
      const { d, base } = yield* current
      const { env } = yield* CliEnv
      const plan = yield* d.post<LaunchPlan>(nodePath(base, node) + "/launch", { harness: Option.getOrUndefined(harness) })
      const vars = Object.entries(plan.env).map(([k, v]) => k + "=" + quote(v))
      const cmd = [...vars, ...plan.command.map(quote)].join(" ")
      const line = "cd " + quote(plan.cwd) + " && " + cmd
      const template = Option.getOrUndefined(terminal) ?? env.AGENTDESK_TERMINAL
      if (printCmd) return yield* emit({ ...plan, shell: line }, () => [line])
      if (template) {
        const script = template.replaceAll("{cwd}", quote(plan.cwd)).replaceAll("{cmd}", quote(cmd))
        const code = yield* Effect.promise(() => runInherited("sh", ["-c", script], plan.cwd, env))
        return yield* code === 0
          ? emit(plan, () => ["Opened " + plan.harness + " in " + plan.cwd])
          : fail("Terminal command failed", Exit.failed)
      }
      const code = yield* Effect.promise(() => runInherited(plan.command[0]!, plan.command.slice(1), plan.cwd, { ...env, ...plan.env }))
      if (code !== 0) return yield* fail(plan.harness + " exited with " + code, Exit.failed)
    })
).pipe(
  Command.withDescription("Open the node's worktree in a harness, with context and session attribution"),
  Command.provide(Daemon.layer)
)

const compare = Command.make("compare", { nodes: Argument.String("node").pipe(Argument.variadic({ min: 2 })) }, ({ nodes }) =>
  Effect.gen(function* () {
    const { d, base } = yield* current
    yield* d.post<StewardRun[]>(base + "/steward?trigger=cli", { job: "compare", compareNodeIds: nodes })
    const [c] = yield* d.get<Comparison[]>(base + "/comparisons")
    const title = (id: string) => c!.facts.find((f) => f.nodeId === id)?.title ?? id
    yield* emit(c, () => [
      c!.summary,
      ...c!.facts.map(
        (f) =>
          "  " +
          f.title +
          " · " +
          f.files.length +
          " files +" +
          f.additions +
          " −" +
          f.deletions +
          (f.overlap.length ? " · overlaps " + f.overlap.join(", ") : "") +
          (f.testStatus ? " · tests " + f.testStatus : "")
      ),
      ...c!.criteria.flatMap((r) => [r.name + ":", ...r.cells.map((cell) => "  " + title(cell.nodeId) + ": " + cell.assessment)]),
      ...(c!.recommendation ? ["Recommendation: " + c!.recommendation] : [])
    ])
  })
).pipe(Command.withDescription("Compare two or more variants side by side"), Command.provide(Daemon.layer))

const decompose = Command.make("decompose", { node }, ({ node }) =>
  Effect.gen(function* () {
    const { d, base } = yield* current
    const runs = yield* d.post<StewardRun[]>(base + "/steward?trigger=cli", { job: "decompose", nodeId: node })
    yield* emit(runs, () => runs.map((r) => r.job + " " + r.status + " · " + r.mutationsCount + " changes"))
  })
).pipe(Command.withDescription("Break a goal or task into dependency-linked child tasks"), Command.provide(Daemon.layer))

const consolidate = Command.make("consolidate", {}, () =>
  Effect.gen(function* () {
    const { d, base } = yield* current
    const runs = yield* d.post<StewardRun[]>(base + "/steward?trigger=cli", { job: "consolidate" })
    yield* emit(runs, () => runs.map((r) => r.job + " " + r.status + " · " + r.mutationsCount + " changes"))
  })
).pipe(Command.withDescription("Merge duplicate findings, re-check stale ones and summarize old events"), Command.provide(Daemon.layer))

const mcp = Command.make("mcp", {}, () =>
  Effect.gen(function* () {
    const daemon = yield* Daemon
    const env = yield* CliEnv
    yield* serveMcp({
      get: (path) =>
        current.pipe(
          Effect.provideService(Daemon, daemon),
          Effect.provideService(CliEnv, env),
          Effect.flatMap(({ base, cwd }) => daemon.get(base + (path === "/context" ? "/context?cwd=" + encodeURIComponent(cwd) : path)))
        )
    })
  })
).pipe(Command.withDescription("Serve search, timeline and item lookup as an MCP server on stdio"), Command.provide(Daemon.layer))

export const app = root.pipe(
  Command.withSubcommands([
    init,
    intake,
    hookCmd,
    brief,
    research,
    show,
    timeline,
    note,
    pin,
    source,
    refreshSources,
    sync,
    fork,
    launch,
    decide,
    compare,
    decompose,
    consolidate,
    mcp,
    status,
    projects,
    ui,
    events,
    skill
  ])
)

/** Renders a failure (JSON on stdout under --json, else stderr) and returns its exit code. */
const report = (cause: Cause.Cause<unknown>, asJson: boolean) =>
  Effect.gen(function* () {
    if (Cause.hasInterruptsOnly(cause)) return Exit.interrupted
    const error = Cause.squash(cause)
    // Parse errors were already printed with help by the CLI presenter.
    if (CliError.isCliError(error)) return Exit.usage
    const failure = error instanceof CliFailure ? error : fail(error instanceof Error ? error.message : String(error), Exit.failed)
    if (asJson) yield* Console.log(JSON.stringify({ error: failure.message, exitCode: failure.code, details: failure.details }))
    else yield* Console.error(failure.message)
    return failure.code
  })

/** Runs one command line to completion and returns its exit code. Never fails. */
export const program = (argv: ReadonlyArray<string>) =>
  Command.runWith(app, { version: pkg.version })(argv).pipe(
    Effect.as<number>(Exit.ok),
    Effect.catchCause((cause) => report(cause, argv.includes("--json")))
  )
