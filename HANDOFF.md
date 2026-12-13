# Handoff: AgentDesk Rewrite (`rewrite/extension`)

## 1. Current State

- **Branch:** `rewrite/extension` (branched from `main` at `45417dc`).
- Phase 0 was committed as `8ce264c`. Phase 1 including Antigravity was committed as `1f940be`. Phase 2 is implemented in the working tree and verified locally with the mock Steward.
- Restart the daemon for migrations 2 (`research_file_stamps`) and 3 (`steward_test_status`). Existing research gets a baseline on its first staleness check. The workspace now uses Bun. See [AGENTS.md](AGENTS.md) for current commands.
- Phase 1 passed format, lint, typecheck, build and 80 tests. The compiled CLI was exercised against an isolated daemon, two Git worktrees and the mock Steward. Live authenticated provider runs remain unverified.
- **Full architecture & roadmap:** See [REWRITE.md](REWRITE.md).

### Phase 5: optional Beads adapter and docs

- `services/beads.ts` mirrors `bd list --all --json` and `bd ready --json` into `beads:<id>` nodes and their `depends_on`/`parent` edges. It is on when `beads_mode` is not `off`, `.beads/` exists and `bd` or `br` is on PATH. Only mirrored nodes and edges between them are touched; a vanished issue parks its node.
- `reconcile` and `decompose` pull first. After the patch commits, the run's new tasks, finished tasks and new dependencies go back through `bd create`/`bd close`/`bd dep add`, then the daemon pulls again. Beads failures are logged and never fail the run.
- `GET /projects/:id/beads`, `POST /projects/:id/beads/sync`, `agentdesk sync` (JSON output is now `{ runs, beads }`) and a Sync Beads button on the map. `docs/architecture.md` is rewritten for the companion. No migration.

### Phase 4: variants, launch, compare, decompose

- `POST /projects/:id/nodes/:node/fork` creates a `variant` node (sibling of the source, `forked_from` edge) with its own worktree on the source's base. `…/decide` records winner, park or dead end (reason required for the latter two). `…/launch` ensures the worktree, runs a pending setup script, recompiles context and returns the command and `AGENTDESK_PROJECT`/`AGENTDESK_NODE` variables; the CLI runs it, prints it (`--print-cmd`) or hands it to a terminal template (`--terminal`, `$AGENTDESK_TERMINAL`).
- Steward `compare` (`compareNodeIds`, ≥2) gets deterministic facts (changed files, line counts, overlap, latest test status, diff excerpt) and returns a trade-off matrix stored in `comparisons` (migration 5). Steward `decompose` (`nodeId`) may only add new child nodes and `depends_on` edges from them.
- context.md gains a "Sibling Variants" section in a variant's worktree. The companion has a Compare tab and fork/launch/decide actions in the node inspector.

### Phase 3: source refresh and drift

- Steward `refresh_sources` re-reads pinned references (never notes) on explicit request only: `agentdesk refresh [ref...]`, the research page's Refresh button, or `POST /projects/:id/steward {"job":"refresh_sources","sourceRefs":[…]}`.
- A first snapshot is a sync. A changed snapshot with a Steward `driftSummary` sets `drift_detected`, records `source_drifted`, shows an alert above every project view and a `[DRIFT]` line in context.md. The same patch may update tasks, brief items and retire findings. `POST /sources/:ref/ack` (or `agentdesk source <ref> --ack`) clears the alert.
- CLI: `agentdesk pin <ref> [--kind]`, `agentdesk pin --note`, `agentdesk source [ref]`. No migration.

### Memory redesign (after Phase 2)

- Migration 4 (`itemized_memory`) itemizes the brief (`brief_items`), adds validity windows and content hashes to research, and lets consolidation collapse timeline events. Restart the daemon to apply it. Design and rationale: [docs/memory.md](docs/memory.md).
- Steward patches use `briefOps` instead of `brief`, and may `supersedes`, `retireResearch` and `confirmResearch`. The new `consolidate` job runs on demand, every 10 digests and on idle projects.
- New recall surface: short refs in context.md, `GET /projects/:id/memory/:ref`, `agentdesk show`, `agentdesk consolidate`, `agentdesk mcp`.
- Not done yet: the measurement questions in docs/memory.md, and a code indexer integration for symbol citations.

### Using Phase 2

- Run `bun run build` and restart the daemon. Open the URL printed by `agentdesk ui`. Register a local repository and provide optional initial context. Select `mock` for a local walkthrough without provider calls. The project header accepts more context with Cmd/Ctrl+Enter. The CLI accepts `agentdesk intake "notes and references"` or piped text.
- Project registration saves the initial note and pinned references in the same transaction. The daemon saves subsequent notes before starting assembly. It passes the input to the selected read-only harness for repository inspection and MCP lookups. A reference without a snapshot stays marked **Reference only**. Paste missing details into the context bar. Failed intakes can be retried from the project header.
- The project routes now include the mind map, session attachment, timeline, research search, pinned sources and context preview. Last checks reports the configured test command's result from reconciliation. Intake does not execute the test command.
- Use arrow keys to navigate the map, or Home and End to jump to the first and last cards. The inspector lists task prerequisites. The Steward can link new tasks and evidence within one proposal. Follow-up intakes preserve completed work and cannot add blockers to existing tasks.
- Validation passed formatting, lint, typecheck, build, 86 Vitest tests and an isolated Chromium walkthrough. After building, run `bun run e2e` to reproduce it. Install Chromium with `bunx playwright-core install chromium` if needed. The test uses a mock Steward, a simulated Codex hook, live session attachment, follow-up notes from the browser and CLI, research search, reload and a mobile viewport. It prints a temporary directory with screenshots and a report.
- Real provider/MCP reads remain unverified. Antigravity's read-only policy disables MCP tools. Phase 3 source refresh and drift detection are still pending.

### Using Phase 1

Build with `bun run build`, put `apps/cli/dist` on the harness PATH and start the daemon with `bun run dev:daemon`. In the target repository, run `agentdesk init` for all harnesses or choose one with `--harness`. A single selection sets the default harness on a newly registered project. Re-running init preserves the existing project settings. Run init in each checkout where you want local hooks.

| Harness | Local integration | Digest boundaries |
| --- | --- | --- |
| Claude Code | `.claude/settings.local.json` and Claude skill | PreCompact, SessionEnd, sync |
| Codex | `.codex/hooks.json` | PreCompact, SessionEnd, sync |
| OpenCode 2 | `.opencode/plugins/agentdesk.ts` journals assistant text and tool identifiers under `.agentdesk/` | Compaction, archive, deletion, sync |
| Antigravity | `.agents/hooks.json` registers SessionStart, captures the conversation ID and transcript path, and injects a context pointer | Explicit sync. [Google's hooks](https://antigravity.google/docs/hooks/) expose Stop without a distinct SessionEnd or PreCompact. |

`agentdesk brief`, `agentdesk timeline --limit 10`, `agentdesk research "query"` and `agentdesk note "finding" --cite README.md:1` use local state. `agentdesk sync` digests qualifying transcript deltas and then reconciles the project, including running its configured test command if present. Steward runs can incur provider charges. Antigravity uses the local `agy` binary in plan mode with per-process write, command and MCP denials. Use `stewardHarness` on the project to choose a different Steward.

### Historical Phase 0 baseline

- `pnpm format:check` (`oxfmt`) — passed (134 files)
- `pnpm lint` (`oxlint`) — 0 warnings, 0 errors (104 files, 108 rules including `agentdesk/no-use-effect` and `agentdesk/prefer-use-reducer`)
- `pnpm typecheck` (`tsc`) — passed across all 10 workspace packages (`contracts`, `db`, `git`, `harness-core`, `harness-claude`, `harness-codex`, `harness-opencode`, `daemon`, `cli`, `web`)
- `pnpm build` — `apps/web`, `apps/daemon`, and `apps/cli` all build cleanly
- `pnpm test` (`vitest run`) — **12/12 test files, 68/68 tests passed**

---

## 2. Product Direction & Locked-In Decisions

AgentDesk is being rewritten as a **local-first extension to Claude Code, Codex, and OpenCode**—**not** a chat replacement and **not** a central MCP hub:

1. **Drop Electron:** Companion Visual Lens is a browser SPA (`apps/web`) served directly by the local daemon at `http://127.0.0.1:4317` (opened via `agentdesk ui`).
2. **Strip legacy up front (treated as a new product):** Old Electron app, ticket/kanban/chat/approval/workflow code, `packages/workflows`, `workflows/`, `prompts/`, empty `packages/jira|linear|task-source`, and Migrations 1–13 are gone. Database starts fresh at **Migration 1 (`initial`)**.
3. **Steward / Orchestrator Agent (no custom MCP connector hub):** A headless Claude Code or Codex run inside the daemon (strictly read-only on repo code) inherits the user's own configured Jira/Confluence/Slack/GitHub MCPs to pull & assemble project context from a **single freeform UI Context Intake box**, then continuously updates project state.
4. **Minimize token usage:** Git/worktree/session/context updates run deterministically with zero tokens. Automatic Steward `digest` triggers only on **`PreCompact`**, **`SessionEnd`**, and explicit **`agentdesk sync`** (skipping trivial deltas; fast/cheap model default; `Stop` and periodic source refresh are opt-in).
5. **Project-local hooks:** `agentdesk init` installs hooks and skills strictly inside the repo (`.claude/settings.local.json`, `.claude/skills/agentdesk/SKILL.md`, `.codex/hooks.json`, `.opencode/plugins/agentdesk.ts`, all git-excluded via `.git/info/exclude`) without modifying `~/`.
6. **Terminal-agnostic:** `.agentdesk/context.md` (read-only, generated, ≤ 3,200 chars, git-excluded) + `agentdesk` CLI works in Rex, tmux, Ghostty, or any shell.
7. **Beads (`bd` / `br`) is strictly optional:** Planned as a Phase 5 task-graph adapter auto-detected when `.beads/` exists; AgentDesk SQLite remains the core brain.

---

## 3. What Was Completed in Phase 0

- **Contracts (`packages/contracts/src/`):**
  - Replaced legacy ticket/workflow/approval types in `ids.ts`, `models.ts`, and `api.ts` with `Project`, `Workspace`, `ProjectNode`, `NodeEdge`, `ProjectGraph`, `Citation`, `ResearchItem`, `ProjectIntake`, `PinnedSource`, `ObservedSession`, `TimelineEvent`, `StewardRun`, `StewardUsage`, `StewardPatch`, `CompiledContext`, and corresponding HTTP request bodies + `ChangeNotice` topics.
  - Preserved `agent-events.ts`, `ApprovalDecision`, `PermissionMode`, `Harness*`, and `Diff` needed by `packages/harness-*` and `packages/git`.
- **Database (`packages/db/src/`):**
  - Fresh Migration 1 in `migrations.ts` and matching Drizzle tables in `schema.ts`: `projects`, `workspaces`, `project_nodes`, `node_edges`, `research_items` + `research_fts` (FTS5 + triggers), `steward_runs`, `project_intakes`, `pinned_sources`, `observed_sessions`, `timeline_events`, `settings`.
  - Updated `packages/db/test/migrations.test.ts` verifying WAL, foreign keys, FTS5 sync triggers, and project cascade deletes.
- **Daemon (`apps/daemon/src/`):**
  - Kept Effect v4 runtime (`runtime.ts`, `server.ts`, `config.ts`, `http/respond.ts`, `http/security.ts`, `http/sse.ts`), `Database`, `Notices`, `Harnesses`, `HarnessSettings`, `Limits`, and all 4 harness packages + `packages/git`.
  - Refactored `services/projects.ts` (added `stewardHarness`, `stewardModel`, `beadsMode`, and `forCwd(cwd)` repo/worktree lookup), `services/workspaces.ts` (node-scoped worktrees + `.agentdesk/` git exclusion), and `services/maintenance.ts` (prunes old ended `observed_sessions` and terminal `steward_runs`).
  - Updated `http/app.ts` & `http/security.ts` to serve `apps/web/dist` at `/` and `/assets/*` (loopback `Host` enforced, no bearer token required for static assets; all API routes strictly require bearer token).
- **CLI (`apps/cli/src/`):**
  - Trimmed to clean Phase 0 baseline (`status`, `projects`, `ui`, `events`, project-local `skill setup|status|show`).
- **Web Companion Shell (`apps/web/`):**
  - New lean Vite + React 19 + TanStack Router/Query + Tailwind v4 SPA (zero Electron; `-418` packages removed from lockfile).
  - Preserved reusable `components/ui/*`, `features/diff/diff-viewer.tsx`, `lib/sse.ts`, `lib/highlight.ts`, `lib/utils.ts`.
  - Added browser-native loopback `DaemonGate` (`/?token=` auto-auth via `agentdesk ui`, `useReducer` + `useSyncExternalStore`) and clean placeholder routes (`/`, `/projects/$projectId`, `/settings`).

### Working-Tree Note

Pre-existing local files on the machine (`docs/react-state.md`, `tools/oxlint-plugin-agentdesk/`, `jsPlugins` in `.oxlintrc.json`, `AGENTS.md` React hook rule update, and `.agents/skills` config in `pnpm-workspace.yaml`) were preserved untouched.

---

## 4. Phase 1 implementation scope

See Section 9 of [REWRITE.md](REWRITE.md) for the original scope.

### 4.1 Daemon Services (`apps/daemon/src/services/`)

1. **`graph.ts` (`Graph`):** CRUD for `project_nodes` and `node_edges`, DAG retrieval (`ProjectGraph`), and deterministic `unblockedTaskIds` calculation (`status` open/active/ready with all `depends_on` / incoming `blocks` tasks done/merged).
2. **`research.ts` (`Research`):** CRUD for `research_items`, citation enforcement (reject empty `citations`), FTS5 search (`research_fts`), and staleness flagging when cited files change.
3. **`timeline.ts` (`Timeline`):** Append + filtered queries for `timeline_events`, publishing `timeline` notices over `Notices`.
4. **`context-compiler.ts` (`ContextCompiler`):** Deterministic generator for `.agentdesk/context.md` (≤ 3,200 chars, git-excluded per repo/worktree) compiling Living Brief, active worktree focus, Git-verified landed/in-flight state, cited research, dead ends, unblocked tasks, pinned sources/drift notices, and CLI recall footer.
5. **`observer.ts` (`Observer`):**
   - Handles `POST /hooks/ingest` (`HookIngestBody`) with `<100ms` fast-ack; resolves project via `Projects.forCwd(cwd)` and upserts `observed_sessions`.
   - Zero-token deterministic Git branch/worktree status refresh.
   - Incremental transcript delta readers for Claude Code (`~/.claude/projects/.../*.jsonl`), Codex (`~/.codex/.../*.jsonl`), and OpenCode, advancing `lastDigestCursor` only after successful digestion.
   - Enforces the token-minimal trigger gate: queues Steward `digest` only on `pre_compact` / `session_end` when delta crosses the non-trivial threshold (never on `stop` by default).
6. **`steward.ts` (`Steward`):**
   - Headless runner using existing `Harnesses` adapters in read-only/plan mode (`PermissionMode = "plan"`), serialized per project via Effect `Semaphore`.
   - Implements `digest` and `reconcile` jobs in Phase 1 (`assemble` in Phase 2, `refresh_sources` in Phase 3, `compare`/`decompose` in Phase 4).
   - Decodes structured `StewardPatch` JSON via Effect `Schema`, applies validated mutations atomically to `Graph`, `Research`, `Timeline`, and triggers `ContextCompiler.compileForProject`.

### 4.2 HTTP Routes (`apps/daemon/src/http/app.ts`)

Add thin Hono handlers for:
- `POST /hooks/ingest`
- `GET/POST /projects/:id/nodes`, `PATCH/DELETE /projects/:id/nodes/:nodeId`, `POST/DELETE /projects/:id/edges`, `GET /projects/:id/graph`
- `GET/POST /projects/:id/research` (`?q=` FTS5 search)
- `GET /projects/:id/timeline`
- `GET /projects/:id/sessions` (observed sessions + attach to node)
- `GET /projects/:id/context` (`?nodeId=`, returns `CompiledContext`) + `POST /projects/:id/context/compile`
- `GET/POST /projects/:id/steward` (run history + trigger `digest`/`reconcile`)

### 4.3 CLI (`apps/cli/src/`)

Add extension commands:
- `agentdesk init [--harness claude|codex|opencode|antigravity|all]` — registers repo, adds `.agentdesk/` and local hook files to `.git/info/exclude`, idempotently writes project-local `.claude/settings.local.json`, `.claude/skills/agentdesk/SKILL.md`, `.codex/hooks.json`, `.opencode/plugins/agentdesk.ts`, compiles initial `.agentdesk/context.md`.
- `agentdesk hook <harness> <event>` — reads hook stdin JSON, posts to `/hooks/ingest` with short timeout, exits 0 cleanly even if daemon is offline so terminal harnesses are never blocked.
- `agentdesk brief`, `agentdesk research [query]`, `agentdesk timeline [--limit N]`, `agentdesk note "<finding>" --cite <ref>`, `agentdesk sync`.

### 4.4 Phase 1 Tests

- `apps/daemon/test/context-compiler.test.ts` (determinism, char cap, dead ends, `.git/info/exclude`)
- `apps/daemon/test/observer.test.ts` (fast-ack hooks, cursor delta tracking, trivial-delta skip gate, unassigned sessions)
- `apps/daemon/test/steward.test.ts` (`MockHarness` `StewardPatch` validation, uncited research rejection, read-only enforcement, per-project `Semaphore`)
- `apps/cli/test/cli.test.ts` (`init` idempotency without clobbering existing hooks, `hook` offline resilience, `research`, `note`, `timeline`, `sync`)

### After Phase 1

- **Phase 2:** UI Context Intake box (`project_intakes` + Steward `assemble` pulling Jira/Confluence/Slack/GitHub via harness MCPs) + Companion Lens views (auto-laid-out Feature Mind Map, Unified Timeline, Research Vault & Pinned Sources, Context Preview, Unassigned Sessions tray).
- **Phase 3:** On-demand `refresh_sources` + Drift Detection alerts.
- **Phase 4:** POC/Variant forking (`agentdesk fork`, terminal-agnostic `agentdesk launch`), decision outcomes, and side-by-side comparison (`diff-viewer.tsx`).
- **Phase 5:** Optional Beads (`bd`/`br`) adapter + docs refresh (done).

---

## 5. Conventions & Reminders

- Follow [AGENTS.md](AGENTS.md): Effect v4 services (`Context.Service` + `Layer`), thin Hono handlers, `Schema.TaggedError` mapped exhaustively in `toHttpError`, Drizzle SQLite, append-only migrations going forward.
- In `apps/web/src`: **never use `useState` or `useEffect`** (`agentdesk/prefer-use-reducer` and `agentdesk/no-use-effect` are lint errors). Use `useReducer`, TanStack Query, Zustand, and `useSyncExternalStore`.
- Run `bun run format`, `bun run lint`, `bun run typecheck`, `bun run test`, and `bun run build` after each vertical slice.
