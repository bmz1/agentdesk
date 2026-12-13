# AgentDesk Rewrite Plan: Harness Extension for Cross-Harness Feature Intelligence

## 1. North Star & Product Boundaries

**What AgentDesk becomes:** A local-first **extension to Claude Code, Codex, and OpenCode**—not a replacement and not a hub.

Developers keep working natively in their preferred terminal multiplexer (Rex, tmux, Ghostty, iTerm, etc.) with native harness TUIs. AgentDesk attaches to those harnesses to solve what none of them handle across sessions, branches, or tools:

1. **Zero-friction project onboarding ("drop everything you have")** — a single freeform input in the UI where you paste your rough goal, Jira keys, Confluence/Slack/GitHub links, and raw notes; the headless **Steward / Orchestrator Agent** (Claude Code or Codex running inside the daemon) parses those references, pulls them through *your harness's existing MCPs*, scans the repo, and assembles the initial project context—then **continuously updates it** as you work and as pinned sources change.
2. **Zero re-explaining** across Claude Code, Codex, OpenCode, and fresh worktrees via a continuously compiled `.agentdesk/context.md` + on-demand CLI recall.
3. **No lost research** — automatically captures architectural discoveries, citations, and dead ends from harness transcripts before compaction or session exit.
4. **Bird's-eye comprehension** — an optional companion visual lens showing the **Feature Mind Map** (Goal → Research → POC Variants → Dead Ends → Remaining Tasks) and **Unified Timeline**.

### Explicit Non-Goals

- **No chat client UI and no Electron shell.** AgentDesk does not render interactive agent chat, composers, or live tool-approval cards—and does not ship an Electron wrapper. The Companion Lens is a pure browser SPA served directly by the local daemon (`http://127.0.0.1:4317`, opened via `agentdesk ui`).
- **No built-in MCP client/connector runtime.** AgentDesk never implements Jira, Confluence, Slack, or GitHub API/OAuth clients; the Steward Agent invokes the harness's own configured MCPs (plus zero-auth paste/file fallbacks).
- **No Kanban board or ticket tracker.** Work is modeled as an evolving, branching feature graph grounded in Git reality.
- **No terminal/multiplexer lock-in and no global harness pollution.** Launch and observation are terminal-agnostic, and hooks are installed **project-locally** per repo rather than globally in `~/`.
- **No mandatory Beads/Dolt dependency.** Beads (`bd` / `br`) is an optional task-graph adapter, never the core storage engine.

---

## 2. Target Architecture

```text
  YOUR TERMINALS (Rex / tmux / Ghostty / any shell)
  ┌─────────────────────────────────────────────────────────────────┐
  │  Native `claude`   │   Native `codex`   │   Native `opencode`   │
  │  • Reads compiled .agentdesk/context.md on startup              │
  │  • Calls `agentdesk research|timeline|source|note` on demand    │
  │  • Fires project-local hooks (SessionStart, PreCompact, End)    │
  └───────────────────┬───────────────────────────────────────▲─────┘
                      │ hook events + git + session logs      │ compiled context.md
                      ▼                                       │ + worktree launch
  ┌───────────────────────────────────────────────────────────┴─────┐
  │                 AGENTDESK LOCAL DAEMON (Effect v4)              │
  │  ┌──────────────────────┐   ┌────────────────────────────────┐  │
  │  │ Deterministic Layer  │   │ Steward Agent (Claude / Codex) │  │
  │  │ • SQLite WAL + FTS5  │◄─►│ • Read-only on repo code       │  │
  │  │ • Git/Worktree watch │   │ • Uses harness's own MCPs      │  │
  │  │ • Hook & log ingester│   │   (Jira/Confluence/Slack/GH)   │  │
  │  │ • Context Compiler   │   │ • Jobs: assemble, refresh,     │  │
  │  │ • Optional Beads sync│   │   digest, reconcile, compare   │  │
  │  └──────────┬───────────┘   └────────────────────────────────┘  │
  └─────────────┼───────────────────────────────────────────────────┘
                │ HTTP + SSE (127.0.0.1:4317)
                ▼
  ┌─────────────────────────────────────────────────────────────────┐
  │       COMPANION VISUAL LENS (Browser SPA served by daemon)      │
  │  • Context Intake Box (drop links, ticket keys, raw notes)      │
  │  • Feature Mind Map (auto-laid-out DAG: POCs, Dead Ends, Gaps)  │
  │  • Unified Timeline (Slack/Confluence/Jira + Sessions + Git)    │
  │  • Remaining Tasks & Drift Alerts                               │
  │  • Side-by-Side Variant/POC Diff & Trade-off Compare            │
  │  • Context Preview & Copy/Launch Command                        │
  └─────────────────────────────────────────────────────────────────┘
```

---

## 3. Core Domain Model (`packages/contracts` & `packages/db`)

Treated as a fresh product on `rewrite/extension`: old legacy migrations were cleared and replaced with a single clean **Migration 1 (`initial`)**. Future schema changes are append-only migrations (never rewrite a released migration).

### 3.1 Core Tables (Migration 1: `initial`)

- **`projects`**: `id`, `key` (unique), `name`, `repo_path`, `default_branch`, `git_provider`, `default_harness`, `steward_harness`, `steward_model`, `beads_mode` (`'auto'`), `test_command`, `setup_command`, `brief`, `status`, `created_at`, `updated_at`.
- **`workspaces`**: `id`, `project_id` (FK → `projects.id` ON DELETE CASCADE), `node_id`, `branch`, `path`, `base_commit`, `cleanup_state`, `setup_state`, `locked_by`, `created_at`.

### 3.2 Extension Feature Graph Tables (Migration 1: `initial`)

1. **`project_nodes`** — the unified graph behind the Mind Map, POC Variants, and Remaining Tasks:
   - `id`, `project_id` (FK → `projects.id`)
   - `kind`: `'goal' | 'exploration' | 'variant' | 'task' | 'decision' | 'dead_end'`
   - `status`: `'open' | 'active' | 'ready' | 'merged' | 'parked' | 'dead_end' | 'done'`
   - `title`, `summary` (concise synthesized state), `outcome_reason` (required when `dead_end` or `parked`, captures *why*)
   - `workspace_id` (nullable FK → `workspaces.id`), `branch`, `base_commit`, `head_commit`
   - `harness` (nullable: last/assigned harness), `external_ref` (nullable: e.g. `beads:<id>` or `jira:<key>`)
   - `verified_at` (nullable: timestamp when deterministic checks/reconciliation confirmed `done`/`merged`)
   - `sort_order`, `created_at`, `updated_at`

2. **`node_edges`** — typed DAG relationships (no flat lists):
   - `id`, `project_id`, `from_node_id`, `to_node_id`
   - `relation`: `'parent' | 'depends_on' | 'blocks' | 'forked_from' | 'supersedes' | 'informs'`
   - `created_at`
   - Unique index on `(from_node_id, to_node_id, relation)`

3. **`research_items` + `research_fts` (FTS5)** — solves *"research lost in harness sessions"*:
   - `id`, `project_id`, `node_id` (nullable)
   - `title`, `finding` (concise factual statement, not prose)
   - `citations` JSON: `Array<{ kind: 'file' | 'commit' | 'url' | 'session' | 'source'; ref: string; excerpt?: string }>`
   - `source_harness`, `source_session_id` (nullable)
   - `stale` (boolean, flagged if cited files changed significantly since capture)
   - `created_at`, `updated_at`
   - FTS5 virtual table over `(title, finding)` powering `agentdesk research <query>`

4. **`project_intakes`** — raw user brain dumps submitted from the UI Context Intake box (initial onboarding or later additions):
   - `id`, `project_id` (FK → `projects.id`)
   - `raw_input` (verbatim user text: goal notes, Jira keys, Confluence/Slack/GitHub URLs, pasted snippets)
   - `status`: `'pending' | 'processing' | 'assembled' | 'failed'`
   - `steward_run_id` (nullable FK → `steward_runs.id`)
   - `created_at`, `assembled_at` (nullable)

5. **`pinned_sources`** — project-scoped external context references extracted automatically from intakes (or pinned explicitly—never org-wide indexing):
   - `id`, `project_id`, `intake_id` (nullable FK → `project_intakes.id`)
   - `kind`: `'jira' | 'confluence' | 'slack' | 'github' | 'linear' | 'url' | 'note'`
   - `title`, `ref` (URL, Jira key, Slack permalink, PR ref, or local file path)
   - `summary` (compiled key requirements/decisions), `raw_snapshot` (cached text)
   - `snapshot_hash`, `last_synced_at`, `drift_detected` (boolean), `drift_summary` (nullable)
   - `created_at`, `updated_at`

6. **`observed_sessions`** — native terminal sessions running *outside* AgentDesk:
   - `id`, `project_id`, `node_id` (nullable — unassigned sessions appear in an inbox tray for 1-click attach)
   - `harness`: `'claude' | 'codex' | 'opencode'`
   - `external_session_id` (provider's native session ID)
   - `cwd`, `branch`, `transcript_path` (nullable)
   - `state`: `'active' | 'idle' | 'ended'`
   - `last_hook_event`, `last_digest_cursor` (byte offset / line number already digested so each chunk is processed once)
   - `summary` (2-line synthesized takeaway)
   - `started_at`, `last_activity_at`
   - Unique index on `(harness, external_session_id)`

7. **`timeline_events`** — unified chronological story across external tools, harnesses, and Git:
   - `id` (auto-increment), `project_id`, `node_id` (nullable)
   - `kind`: `'intake_submitted' | 'context_assembled' | 'source_synced' | 'source_drifted' | 'session_started' | 'session_digested' | 'research_captured' | 'variant_forked' | 'variant_decided' | 'commit_landed' | 'task_updated' | 'context_compiled' | 'steward_run'`
   - `actor` (`user | steward | hook | git`), `harness` (nullable)
   - `title`, `detail`, `citations` JSON, `at`

8. **`steward_runs`** — visibility, cost tracking, and recovery for headless Steward passes:
   - `id`, `project_id`, `node_id` (nullable)
   - `job`: `'assemble' | 'refresh_sources' | 'digest' | 'reconcile' | 'decompose' | 'compare'`
   - `trigger`: `'intake' | 'manual' | 'scheduled_refresh' | 'hook_precompact' | 'hook_stop' | 'hook_session_end' | 'git_commit' | 'cli'`
   - `harness`, `model`, `status`: `'queued' | 'running' | 'completed' | 'failed' | 'cancelled'`
   - `input_summary`, `mutations_count`, `usage` JSON (`inputTokens`, `outputTokens`, `costUsd`), `error`
   - `started_at`, `finished_at`

### 3.3 Legacy Tables Policy (Cleared in Phase 0)

Retired legacy tables (`tickets`, `tickets_fts`, `workflow_runs`, `step_runs`, `agent_sessions`, `agent_events`, `approvals`, `artifacts`, `workflow_definitions`, `project_memory`, `activity_events`) and old migrations 1–13 were removed cleanly in Phase 0, starting fresh with Migration 1.

---

## 4. Compiled `.agentdesk/context.md` Contract (Zero Markdown Rot)

**Core invariant:** `.agentdesk/context.md` is **generated, read-only output** compiled deterministically by the daemon (`ContextCompiler` service). Worker harnesses never append to it directly. It is git-excluded via `.git/info/exclude` (reusing the pattern in `apps/daemon/src/services/workspaces.ts` and `memory.ts`), keeping teammate PRs clean.

### Strict Size Budget & Structure (~600–800 tokens / ≤ 3,200 chars)

Each worktree gets its own tailored `.agentdesk/context.md` reflecting its active node/branch:

```markdown
<!-- Generated by AgentDesk (do not hand-edit). Updated: 2026-12-12T15:56Z -->
# Feature: <Project Name> (<KEY>)
## Goal
<2–4 line living brief>

## Current Worktree Focus
- Node: <Variant B — SQLite Observer> (`branch: feat/context-sync-b`, base: `a1b2c3d`)
- Mission: <exact objective for this branch/session>

## Built & In-Flight (Git-verified)
- Landed on `main`: <bulleted verified milestones + short SHAs>
- Active sibling worktrees: <branch — 1-line status + overlapping files warning if any>

## Key Research & Decisions (Cited)
- <Fact/decision> (`src/billing/retry.ts:44`)
- <External constraint> (`slack:#payments`, synced 14m ago)

## Tried & Rejected (Do Not Repeat)
- Variant A (`feat/context-sync-a`): <1-line reason it was parked/rejected>

## Remaining Tasks (Unblocked First)
- [ ] <Task title> (`node:abc123`)
- [ ] <Task title> (blocked by `node:abc123`)

## Pinned Sources
- Jira `ENG-412` (synced 20m ago)
- Confluence `RFC: Context Sync` [DRIFT DETECTED — run `agentdesk source <id>`]

## Deep Recall (CLI)
Run `agentdesk research "<query>"`, `agentdesk timeline --limit 10`, `agentdesk source <id>`, or `agentdesk note "<finding>" --cite <file:line>` for full detail without bloating context.
```

---

## 5. Harness Extension & Observation Layer

`agentdesk init` registers the repo and installs **project-local** attach points (never mutating global `~/.claude` or `~/.codex` configs). All harnesses normalize into one daemon endpoint: `POST /hooks/ingest` (called by `agentdesk hook <harness> <event>`).

| Harness | Project-Local Files Written (git-excluded) | Startup Context | Lifecycle Capture (Token-Minimal) | Fallback |
| --- | --- | --- | --- | --- |
| **Claude Code** | `.claude/settings.local.json` + `.claude/skills/agentdesk/SKILL.md` | `SessionStart` hook outputs concise pointer/brief + `@.agentdesk/context.md` | `PreCompact` + `SessionEnd` (no `Stop` hook by default; opt-in only) → `agentdesk hook claude <event>` | Transcript JSONL reader (`~/.claude/projects/...`) |
| **Codex CLI** | `.codex/hooks.json` + local skill / `AGENTS.md` pointer | `SessionStart` hook / `.agentdesk/context.md` pointer | `SessionEnd` / explicit `agentdesk sync` (`Stop` opt-in only) → `agentdesk hook codex <event>` | Local `~/.codex/` JSONL session watcher |
| **OpenCode** | `.opencode/plugins/agentdesk.ts` + local skill | Plugin injects `.agentdesk/context.md` summary on session start | Session compaction & end events → `agentdesk hook opencode <event>` | Local OpenCode session storage watcher |
| **Git (All)** | `.git/info/exclude` ignores `.agentdesk/` and local hook files | Deterministic zero-token branch/worktree tracking | Daemon git poller / optional local `post-commit` hook (zero-token git metadata update; Steward `reconcile` only on explicit sync or merge) | Deterministic `git status`, `git worktree list`, `git log` |

### Attribution & Unassigned Sessions

- Sessions started via `agentdesk launch <node>` carry `AGENTDESK_PROJECT` and `AGENTDESK_NODE` env vars (and run inside the node's worktree), giving 100% deterministic attribution.
- Sessions started manually in any terminal tab are matched by `cwd` → worktree/repo path. If matched to a repo without a specific node, they appear in the companion UI's **"Unassigned Sessions"** tray for 1-click attachment (or auto-attached to the active branch's node).

### Terminal-Agnostic Launching

`agentdesk launch <node> [--harness claude|codex|opencode] [--print-cmd] [--terminal auto|current|rex|tmux|ghostty|custom]`
1. Ensures the node's worktree exists (running `setupCommand` if pending) and recompiles `.agentdesk/context.md` scoped to that node.
2. Defaults to printing or running the native command in the current shell (`--print-cmd` copies/prints a single shell line for any terminal).
3. Optional user-configured terminal template in settings (e.g., `rex` tab command, `tmux new-window`, `ghostty`, etc.) lets the UI's **"Launch in Terminal"** button open a tab cleanly without hard-coding any multiplexer into AgentDesk.

---

## 6. The Steward / Orchestrator Agent

Instead of building bespoke MCP connectors or custom LLM loops, AgentDesk runs a **Steward Agent** using the existing structured harness adapters (`packages/harness-claude`, `packages/harness-codex`, `packages/harness-opencode`).

### Guardrails

1. **Read-only on repository code:** Launched in plan/read-only mode (Claude `--permission-mode plan`, Codex read-only sandbox, OpenCode edit/shell denied). It cannot modify source files.
2. **Inherits the user's MCPs naturally:** Because it invokes the user's local `claude` or `codex` binary, it automatically has access to any configured Jira, Confluence, Slack, or GitHub MCP servers.
3. **Structured patch output only:** The Steward emits a typed `StewardPatch` JSON document (validated with Effect `Schema`) containing proposed mutations:
   - `upsertResearch` (rejected if `citations` is empty — **no uncited prose**)
   - `upsertNodes` / `updateNodeStatus` / `addEdges`
   - `recordDeadEnd` (requires `outcomeReason`)
   - `updatePinnedSource` (new `summary`, `snapshotHash`, `driftSummary`)
   - `appendTimeline`
4. **Strict token minimization:**
   - **Zero-token deterministic path first:** Git status, branch HEADs, worktree file-overlap detection, `observed_sessions` state, and `.agentdesk/context.md` recompilation run purely in TypeScript/SQLite with **zero LLM tokens**.
   - **No automatic `Stop` triggers by default:** Steward `digest` fires *only* on high-value boundaries—**`PreCompact`**, **`SessionEnd`**, and explicit **`agentdesk sync`** / UI click (with `Stop` strictly opt-in).
   - **Delta cursor + signal gate:** Uses `observed_sessions.last_digest_cursor` so each transcript chunk is read once, and skips spawning the Steward completely if the delta is trivial (e.g., fewer than 2 assistant turns and no file/tool activity).
   - **Tiered model config:** Cheap/fast model default for `digest` (e.g., Haiku / mini); flagship model only for user-initiated `assemble`, `compare`, and `decompose`.
   - **Serialized execution:** Per-project Effect `Semaphore` (max 1 Steward run per project at a time, cancelling stale superseded runs cleanly).

### The Steward Jobs & Continuous Update Loop

| Job | Trigger | Inputs | Outputs |
| --- | --- | --- | --- |
| **`assemble`** | User submits initial (or additional) freeform context in the UI intake box or runs `agentdesk intake` | `project_intakes.raw_input` + existing project brief/state + user's harness MCPs + read-only repo scan | Extracts & pins Jira/Confluence/Slack/GitHub refs into `pinned_sources`, pulls content via MCPs, synthesizes/updates Living Brief, seeds cited `research_items`, proposes initial Mind Map tasks/explorations, writes Timeline, compiles `.agentdesk/context.md` |
| **`refresh_sources`** | User clicks Refresh or runs `agentdesk refresh` (optional manual/pre-launch check; no background polling by default) | Existing `pinned_sources` refs + previous `snapshot_hash` + user's harness MCPs | Updated snapshots, **Drift Alerts** (`source_drifted`) when external requirements/Slack decisions change, updated Remaining Tasks & `.agentdesk/context.md` |
| **`digest`** | `PreCompact`, `SessionEnd`, or explicit `agentdesk sync` (skipped if delta below signal threshold) | Transcript delta since `last_digest_cursor` + `git diff --stat` + active node | Cited `research_items`, `dead_end`/`decision` nodes, updated session & node summaries, Timeline entry, recompiled `.agentdesk/context.md` |
| **`reconcile`** | Explicit `agentdesk sync` or branch merge to target branch | Living brief + pinned source requirements + `git log`/diffs + test command result | Marks verified tasks `done`/`merged`, flags unaddressed gaps as remaining tasks, marks stale research |
| **`decompose`** | User asks to break down a goal or complex node | Goal/node + current research vault + repo structure | Child `task` / `exploration` nodes + `depends_on` edges (and syncs to Beads if enabled) |
| **`compare`** | User selects 2+ Variant/POC nodes | Diffs, file lists, test status, and research/notes for each variant | Structured side-by-side trade-off matrix stored on the comparison view |

**How continuous updates stay coherent:**
- **Initial assembly:** Paste everything you have into the UI's Context Intake box (goal, links, ticket keys, raw snippets) → `assemble` pulls external sources via MCP + inspects the repo → populates the Living Brief, Mind Map, Research Vault, Timeline, and `.agentdesk/context.md`.
- **Adding new context mid-project:** Drop a new Slack thread, PR link, or note into the same intake box anytime → `assemble` merges only the delta into existing project state without overwriting completed work or dead ends.
- **Ongoing work updates:** As you code in Claude Code / Codex / OpenCode in your terminal, hooks + Git watchers trigger `digest` / `reconcile`, and `refresh_sources` checks pinned external links for drift—continuously keeping the Mind Map, Timeline, Remaining Tasks, and `.agentdesk/context.md` current.

---

## 7. Optional Beads (`bd` / `br`) Integration

Beads stays **strictly optional** and isolated behind a thin service (`apps/daemon/src/services/beads.ts`):

- **Detection:** If `projects.beads_mode !== 'off'` and `<repoPath>/.beads/` exists and `bd` or `br` is on `PATH`, enable sync.
- **Boundary:**
  - Beads owns **task execution items and dependency edges** (`blocks`, `depends_on`, `ready` state).
  - AgentDesk SQLite owns **Research Vault, Pinned Sources, Drift Alerts, POC Variant comparisons, Observed Sessions, and Timeline** (keeping `.beads/issues.jsonl` clean).
- **Sync behavior:**
  - Read `bd list --json` / `bd ready --json` (or `br`) into `project_nodes` (`kind: 'task'`, `external_ref: 'beads:<id>'`) and `node_edges`.
  - When the Steward runs `decompose` or `reconcile` on a Beads-enabled repo, task mutations call `bd create` / `bd close` / `bd dep add` so terminal harnesses using `bd ready` see updates immediately.

---

## 8. Codebase Audit: Keep vs. Refactor vs. Remove

Grounded in the current workspace layout:

### Keep (Core Leverage)

| Path | Role in Rewrite |
| --- | --- |
| `packages/harness-core`, `harness-claude`, `harness-codex`, `harness-opencode` | Headless structured execution engine for the **Steward Agent** (no PTY scraping) + rate-limit telemetry |
| `packages/git` | Git worktrees, branch/commit inspection, diff stats, file-overlap detection |
| `apps/daemon/src/server.ts`, `config.ts`, `observability.ts`, `logging.ts`, `http/respond.ts`, `http/security.ts`, `http/sse.ts` | Local loopback HTTP/SSE daemon, Effect `ManagedRuntime`, OTLP spans |
| `apps/daemon/src/services/database.ts`, `notices.ts`, `harnesses.ts`, `limits.ts`, `workspaces.ts`, `harness-settings.ts` | SQLite WAL, live PubSub/SSE invalidation, harness detection, worktree management |
| `apps/web/src/features/diff/diff-viewer.tsx`, `components/ui/*`, `lib/api.ts`, `lib/sse.ts`, `lib/queries.ts` *(moved from `apps/desktop/src/renderer`)* | Diff rendering for Variant/POC comparison + UI primitives + SSE query cache |

### Refactor / Evolve

| Path | Transformation |
| --- | --- |
| `packages/contracts/src/` | Replace ticket/workflow/approval schemas with `ProjectNode`, `NodeEdge`, `ResearchItem`, `ProjectIntake`, `PinnedSource`, `ObservedSession`, `TimelineEvent`, `StewardRun`, `StewardPatch`, `HookIngestEvent` |
| `packages/db/src/schema.ts`, `migrations.ts` | Add Migration 14 (`extension_feature_graph`) migrating `project_memory`, creating new tables + FTS5, and dropping retired legacy tables |
| `apps/daemon/src/services/memory.ts` → `context-compiler.ts` | Replace freeform memory proposals with deterministic, size-capped `.agentdesk/context.md` compilation per worktree |
| `apps/daemon/src/services/projects.ts` | Add `stewardHarness`, `stewardModel`, `beadsMode`, repo-path lookup (`forCwd`) |
| `apps/daemon/src/http/app.ts` | Strip legacy ticket/workflow/approval/chat routes; add `/hooks/ingest`, `/projects/:id/intakes`, `/projects/:id/graph`, `/projects/:id/timeline`, `/projects/:id/research`, `/projects/:id/sources`, `/projects/:id/steward`, `/projects/:id/context`, and serve static `apps/web/dist` assets directly |
| `apps/cli/src/` (`commands.ts`, `main.ts`, `skill.ts`) | Elevate CLI to primary product entry point: `init`, `hook`, `intake`, `brief`, `research`, `timeline`, `source`, `pin`, `note`, `node`, `fork`, `launch`, `refresh`, `sync`, `compare`, `ui` |
| `apps/desktop/src/renderer/` → `apps/web/` | Drop Electron completely; lean Vite SPA (`@agentdesk/web`) with the 4-view Companion Lens + Context Intake bar |

### Remove Immediately in Phase 0

| Path | Reason |
| --- | --- |
| `apps/desktop/src/main`, `src/preload`, `electron-builder.yml`, `electron.vite.config.ts`, `e2e/native-badge.e2e.mjs`, `scripts/stage-package.mjs`, Electron dependencies | Dropping Electron; browser SPA is served directly by the daemon |
| `packages/jira`, `packages/linear`, `packages/task-source` | Empty leftover directories from Migration 12 |
| `packages/workflows`, `workflows/`, `prompts/` | Replaced by typed Steward jobs & prompts |
| `apps/daemon/src/services/tickets.ts`, `approvals.ts`, `workflows.ts`, `attachments.ts`, `sessions.ts`, `activity.ts` + corresponding legacy tests & `seed-demo.ts` | Clean slate for `graph.ts`, `research.ts`, `intakes.ts`, `sources.ts`, `observer.ts`, `timeline.ts`, `steward.ts`, `context-compiler.ts` |
| Legacy chat/ticket/job/agent/inbox/today/workflow renderer features & routes | Replaced cleanly in `apps/web/` by the Companion Lens routes |

---

## 9. Phased Implementation Roadmap

Each phase produces a working, testable vertical slice that passes `pnpm typecheck`, `pnpm lint`, `pnpm test`, and `pnpm build`.

### Phase 0 — Strip Legacy, Drop Electron & Schema Foundation
- Drop Electron (`apps/desktop` → lean `apps/web` Vite SPA keeping `components/ui/*`, `features/diff/diff-viewer.tsx`, `lib/*`, and minimal shell; update root `package.json` and `pnpm-workspace.yaml`).
- Remove empty `packages/jira`, `packages/linear`, `packages/task-source`, plus `packages/workflows`, `workflows/`, `prompts/`, and legacy ticket/chat/approval/workflow daemon services, routes, and tests.
- Define clean Effect `Schema` contracts in `packages/contracts/src/` (`graph.ts`, `research.ts`, `intakes.ts`, `sources.ts`, `observer.ts`, `timeline.ts`, `steward.ts`).
- Replace `packages/db/src/migrations.ts` and `packages/db/src/schema.ts` with a clean **Migration 1 (`initial`)** defining all extension tables + `research_fts` (clearing legacy migrations 1–13).
- Verify `pnpm typecheck`, `pnpm lint`, `pnpm test`, and `pnpm build` are green on the clean slate.

### Phase 1 — Harness Extension Core (Project-Local Hooks + `.agentdesk/context.md` + CLI)
- **Daemon services:**
  - `Graph` (`project_nodes` + `node_edges` CRUD + DAG queries + unblocked-task computation).
  - `Research` (`research_items` + FTS5 search + citation validation + staleness checks).
  - `Timeline` (`timeline_events` append + filtered queries + SSE notices).
  - `Observer` (`observed_sessions` lifecycle, `POST /hooks/ingest`, transcript delta readers for Claude Code JSONL, Codex JSONL, and OpenCode, plus zero-token Git branch/commit/worktree reconciliation).
  - `ContextCompiler` (deterministic `.agentdesk/context.md` generator with strict char/token cap, git-excluded per worktree).
  - `Steward` (`digest` + `reconcile` jobs using existing `HarnessAdapter`s in read-only mode, cursor-tracked delta gating, cheap default model for `digest`, per-project `Semaphore`, validated `StewardPatch` application).
- **CLI (`apps/cli`):**
  - `agentdesk init [--harness claude|codex|opencode|all]` — registers current repo, adds `.agentdesk/` and local hook files to `.git/info/exclude`, installs **project-local** hooks & skills (`.claude/settings.local.json`, `.claude/skills/agentdesk/SKILL.md`, `.codex/hooks.json`, `.opencode/plugins/agentdesk.ts`), writes initial `.agentdesk/context.md`.
  - `agentdesk hook <harness> <event>` (fast, non-blocking <100ms exit; queues async work in daemon only on `PreCompact` / `SessionEnd` with sufficient delta).
  - `agentdesk brief`, `agentdesk research <query>`, `agentdesk timeline`, `agentdesk note "<finding>" --cite <ref>`, `agentdesk sync`.
- **Outcome:** Work natively in Claude Code & Codex in any terminal; research, dead ends, and remaining tasks are captured with minimal token usage and `.agentdesk/context.md` stays fresh across harnesses.

### Phase 2 — Companion Browser Lens + Context Intake & Auto-Assembly
- Serve `apps/web/dist` directly from the daemon (`GET /` on `127.0.0.1:4317`, opened via `agentdesk ui` with loopback auth handling).
- **Unified Context Intake & Steward `assemble`:**
  - Single prominent freeform input on project creation and inside the project header (*"Drop initial context: goal, Jira keys, Confluence/Slack/GitHub links, pasted notes..."*).
  - Submitting saves a `project_intakes` record and launches Steward `assemble`: parses links/keys into `pinned_sources`, fetches external content via the harness's own MCPs (gracefully falling back to verbatim pasted text when an MCP isn't connected), scans relevant repo files, populates the Living Brief, Research Vault, initial Mind Map tasks, Timeline, and compiles `.agentdesk/context.md`.
  - Submitting additional notes/links later merges incrementally without clobbering existing progress.
  - CLI parity: `agentdesk intake "<raw context or links>"` (or stdin pipe).
- Build the clean, keyboard-first Companion Lens views in `apps/web/src/`:
  1. **`/projects/$projectId/map`** — Auto-laid-out **Feature Mind Map** (DAG tree: Goal → Research / Explorations / POC Variants / Dead Ends / Remaining Tasks) with live badges (harness, active session, diff stats, check status), persistent **Context Intake** bar, and right-hand Node Inspector.
  2. **`/projects/$projectId/timeline`** — **Unified Timeline** filtering by intake/source/session/git/decision with clickable citations.
  3. **`/projects/$projectId/research`** — Searchable **Research Vault** + **Pinned Sources** + live `.agentdesk/context.md` preview.
  4. **Unassigned Sessions tray** — 1-click snap for manually opened terminal tabs.
- Live SSE updates whenever intakes assemble, hooks fire, commits land, or Steward finishes a pass.

### Phase 3 — On-Demand External Refresh & Drift Detection
- **Steward `refresh_sources` job:** Re-fetches `pinned_sources` via harness MCPs on explicit click or `agentdesk refresh` (no background polling by default to keep token spend near zero) and compares `snapshot_hash`.
- **Drift Detection:** When an external Jira ticket, Confluence RFC, Slack thread, or GitHub PR changes after work started, record a `source_drifted` timeline event, surface a **Drift Alert** banner on the Mind Map, update Remaining Tasks, and include a compact drift notice in `.agentdesk/context.md`.
- **CLI:** `agentdesk pin <ref> [--kind jira|confluence|slack|github|url]`, `agentdesk pin --note "..."` (zero-auth fallback), `agentdesk source <id>`, `agentdesk refresh`.

### Phase 4 — POC Variants, Worktree Forking & Side-by-Side Comparison
- **CLI & UI actions:**
  - `agentdesk fork <node> --title "<Variant B>" [--from <node|branch>]` — creates sibling worktree from the same base commit, links `forked_from` edge, compiles `.agentdesk/context.md` including *"Sibling Variant A tried X..."*.
  - `agentdesk launch <node> [--harness claude|codex|opencode] [--print-cmd] [--terminal ...]` — terminal-agnostic launch with optional configurable Rex / tmux / Ghostty / custom templates.
  - `agentdesk decide <node> --winner | --park "<reason>" | --dead-end "<reason>"` — records *why* so rejected variants stay collapsed in the tree and feed future context packets.
- **Steward `compare` job + Compare View:** Side-by-side comparison of 2+ Variant worktrees (architectural trade-offs, files touched, overlapping files, test status, plus `diff-viewer.tsx`).
- **Steward `decompose` job:** Turn a fuzzy goal or remaining gap into dependency-linked child tasks/explorations.

### Phase 5 — Optional Beads Adapter & Docs Polish
- Add `apps/daemon/src/services/beads.ts` auto-detecting `.beads/` and bridging `bd` / `br` (`list --json`, `ready --json`, `create`, `close`, `dep add`) into `project_nodes` + `node_edges`.
- Update [README.md](README.md), [docs/architecture.md](docs/architecture.md), [docs/operations.md](docs/operations.md), and [AGENTS.md](AGENTS.md) to reflect the new extension architecture.

---

## 10. Verification Plan

1. **Daemon & Extension Unit/Integration Tests (`@effect/vitest` + `TestClock`):**
   - `migrations.test.ts`: Migration 13 → 14 upgrade (`project_memory` preservation, legacy table drop, FTS5 triggers, foreign key integrity).
   - `context-compiler.test.ts`: Determinism, strict character budget cap, dead-end inclusion, drift banners, worktree-specific focus, `.git/info/exclude` hygiene.
   - `observer.test.ts`: Claude/Codex/OpenCode project-local hook ingestion, `<100ms` fast-ack behavior, transcript byte/line cursor tracking (no duplicate digestion), trivial-delta skip gate (zero tokens spent), unassigned session matching.
   - `steward.test.ts`: `MockHarness` Steward runs verifying `assemble` (freeform intake → extracted `pinned_sources` + Living Brief + initial tasks + compiled `.agentdesk/context.md`, plus incremental second intake without clobbering prior state), `StewardPatch` schema validation, rejection of uncited research, read-only permission enforcement, per-project `Semaphore` serialization, and `refresh_sources` drift detection.
   - `beads.test.ts`: Mocked `bd`/`br` CLI sync preserving non-task AgentDesk data.
2. **CLI Tests (`apps/cli/test/`):**
   - `init` (idempotent project-local hook/skill installation without clobbering existing `.claude/settings.local.json` or `.codex/hooks.json`, plus `.git/info/exclude`), `hook`, `intake`, `research`, `pin`, `fork`, `launch --print-cmd`, `ui`.
3. **Browser E2E (`apps/web/e2e/`):**
   - Isolated daemon + mock Steward verifying the Context Intake box → initial assembly populating the Mind Map + Timeline + `.agentdesk/context.md`, live SSE update after simulated hook ingest, Drift Alert visibility, and 2-variant comparison view.
4. **Real-CLI Smoke Test (`AGENTDESK_SMOKE=claude,codex pnpm test:smoke`):**
   - End-to-end verification: Claude session runs → `SessionEnd` hook fires → Steward digests finding → `.agentdesk/context.md` updates → Codex reads compiled context cleanly with zero re-explaining.

---

## 11. Locked-In Decisions

1. **Drop Electron:** Serve the Companion Lens (`apps/web`) directly from the local daemon (`http://127.0.0.1:4317`, opened via `agentdesk ui`).
2. **Strip legacy in Phase 0 (treated as a new product):** Clean slate—remove Electron, chat/ticket/approval/workflow services/routes/UI, `packages/workflows`, `workflows/`, `prompts/`, and replace legacy migrations 1–13 with a clean Migration 1.
3. **Minimize token usage:** Zero-token deterministic git/hook/context updates; Steward `digest` runs only on `PreCompact`, `SessionEnd`, and explicit `agentdesk sync` (with trivial-delta skipping and a fast/cheap model default; `Stop` and periodic source refresh are opt-in).
4. **Project-local hooks:** `agentdesk init` installs hooks and skills strictly inside the project repo (`.claude/settings.local.json`, `.codex/hooks.json`, `.opencode/plugins/agentdesk.ts`, all git-excluded via `.git/info/exclude`) without touching `~/`.
