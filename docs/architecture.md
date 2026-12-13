# Architecture

AgentDesk is a local companion for the coding agents you already run in a terminal (Claude Code, Codex, OpenCode, Antigravity). It does not run your sessions. It watches them through hooks, keeps the project's memory, and hands every agent a short, current briefing. See [REWRITE.md](../REWRITE.md) for the product plan and [memory.md](memory.md) for the memory model.

## Runtime topology

```
terminal agents ──hooks──▶ agentdesk hook ──POST /hooks/ingest──┐
agentdesk CLI / MCP (stdio) ─────────── HTTP ───────────────────┤
browser companion (apps/web) ───── HTTP + SSE /events ──────────┤
                                                                ▼
                         daemon (127.0.0.1, one per data dir)
              SQLite (WAL) · Steward runs · worktrees · context.md
```

- **Daemon** (`apps/daemon`) owns all state: SQLite, Git worktrees, the Steward's headless harness runs and the compiled `.agentdesk/context.md` files. It listens on `127.0.0.1` only, writes `~/.agentdesk/daemon.json` (URL, token, pid) for discovery, and takes `daemon.lock` so only one daemon runs per data directory. It also serves the built companion from `apps/web/dist`.
- **CLI** (`apps/cli`) is the main entry point: `init`, `hook`, `intake`, `brief`, `research`, `note`, `show`, `timeline`, `pin`, `source`, `refresh`, `sync`, `fork`, `launch`, `decide`, `compare`, `decompose`, `consolidate`, `status`, `skill`, `ui` and `mcp`. Exit codes are stable. `agentdesk mcp` is a stdio MCP server that exposes search, timeline, get-by-ref and the brief to any harness.
- **Companion** (`apps/web`) is a Vite SPA with TanStack Router and Query. It has four views (map, research, timeline, compare) and the context intake bar. Server state is held only in the Query cache, and `/events` change notices invalidate it.

## Effect v4 in the daemon

Hono is only the transport. Every handler runs one Effect on a `ManagedRuntime` (`http/respond.ts`): it decodes bodies with `Schema`, opens a span per route, and maps tagged errors (`NotFound`, `BadRequest`, `Conflict`, `DbError`, `GitError`, `HarnessError`) to HTTP statuses.

Services are `Context.Service` classes with a `static layer`, composed in `runtime.ts`:

```
DaemonConfig · NodeServices (ChildProcessSpawner) · Observability
 └─ Database (better-sqlite3, WAL, migrations) · Notices (PubSub)
     └─ HarnessSettings · Limits
         └─ Graph · Research · Memory · Sources · Timeline · Projects · Workspaces · Harnesses · Maintenance
             └─ ContextCompiler
                 └─ Steward · Variants
                     └─ Observer · Intakes
```

- **One transaction per write.** `projectStore` runs a synchronous better-sqlite3 transaction and then publishes change notices by topic. The Steward applies a whole patch in one transaction, so one bad reference rolls back all of it.
- **Processes.** Harness runs and short commands (`git`, test commands) go through `effect/process`. That gives detached process groups and SIGTERM, then SIGKILL, when a scope closes. Services capture the spawner in their layer, which keeps it out of their interfaces.
- **Serialization.** Steward runs are serialized per project by a `Semaphore`. Background loops, such as idle consolidation and transcript polling, are `forkScoped` and stop with the runtime.
- **Observability.** `Effect.fn("Service.method")` spans are exported over OTLP when `OTEL_EXPORTER_OTLP_ENDPOINT` is set. Logs go to a redacted JSON-lines file.

## Observing sessions

`agentdesk init` installs harness hooks that call `agentdesk hook`. The hook posts a `HookIngestBody` to `/hooks/ingest`, and the `Observer` service handles it:

1. It resolves the project from the session's `cwd` (`Projects.forCwd`, which covers worktrees) and upserts an `observed_sessions` row. The row records the branch and is attributed to a node when the cwd is that node's worktree.
2. It recompiles `.agentdesk/context.md` for that worktree. The compiler refuses to write the file if Git tracks it.
3. At session end or before a compaction, it queues a `digest` Steward run. That run reads the transcript from the session's last digest cursor (`transcript.ts`). Repositories that opted in are also polled for new commits.

No adapter parses terminal output. Hook events and transcript files are the only inputs.

## The Steward

The Steward is a read-only, headless run of a configured harness: plan permission mode, every approval denied, and a cheap model by default for digests. Its input is a JSON evidence bundle:

- the compiled context
- the graph
- the brief as items with refs
- the job's own evidence, such as a transcript delta, a Git diff and test output, sources with their previous snapshots, variant facts and diffs, or consolidation candidates

It must return only a `StewardPatch`, which is decoded with `onExcessProperty: "error"`.

| Job | Trigger | May change |
| --- | --- | --- |
| `assemble` | context intake | brief, nodes, edges, research, sources (references resolved through MCP) |
| `digest` | session end, pre-compact, `agentdesk sync` | brief ops, nodes, edges, research, timeline |
| `reconcile` | `agentdesk sync` | node status against Git and the project's test command; cannot mark work done while tests fail |
| `refresh_sources` | `agentdesk refresh` | snapshots of pinned sources; a changed snapshot with a summary becomes a drift alert |
| `consolidate` | every N digests, idle time, `agentdesk consolidate` | merge or retire research, prune harmful brief items, summarize old timeline events; never the graph |
| `decompose` | `agentdesk decompose <node>` | only new task/exploration nodes under the target, with `depends_on` edges from them |
| `compare` | `agentdesk compare <a> <b>…` | one stored comparison; never the graph or brief |

Each job's limits are enforced in `steward.ts` before anything is written, not left to the prompt.

## Memory and context

The memory model is described in [memory.md](memory.md). In short:

- The **Living Brief** is a list of `brief_items`, edited by add, update, remove and mark operations.
- **Research** findings carry validity windows (`valid_from`, `invalidated_at`, `superseded_by`) and content hashes of the lines they cite, so a finding goes stale when the code it cites changes.
- Every item has a short ref (`b:`, `r:`, `n:`) that `agentdesk show` and the MCP server open.

`ContextCompiler` writes a size-capped `.agentdesk/context.md` into the main checkout and each worktree. It contains the brief, drift alerts, the current node and its prerequisites, sibling variants, current research and recent timeline events, each section with its own budget.

## Variants

`Variants.fork` creates a `variant` node beside its source, adds a `forked_from` edge, and allocates a Git worktree from the source's base commit. `launch` runs the project setup script once, then starts the native harness in that worktree with `AGENTDESK_PROJECT` and `AGENTDESK_NODE` set, so the session's hooks attribute back to the variant. `compare` builds `VariantFacts` from Git (changed files, overlap, the latest test status), and the Steward turns them into a criteria table. `decide` records merge, park or dead end, and park and dead end require a reason.

## Data model

See `packages/db/src/schema.ts` and `migrations.ts`, where migrations are append-only. The main tables:

- `projects`
- `project_nodes` and `node_edges`, the feature graph
- `brief_items`
- `research_items`, with FTS5
- `pinned_sources`
- `project_intakes`
- `observed_sessions`
- `timeline_events`
- `steward_runs`
- `comparisons`
- `workspaces`, the worktrees

`timeline_events` is the audit trail. Consolidation summarizes old events by pointing them at a summary event (`summary_id`) rather than deleting them.

## Change notices

Every write publishes coarse topics through `Notices`: graph, research, brief, timeline, steward, sessions, sources, intakes, comparisons and projects. `GET /events` streams them over SSE, and the companion invalidates matching TanStack Query keys. After a reconnect the companion invalidates everything once, because notices sent while it was disconnected are lost.
