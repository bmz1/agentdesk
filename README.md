<h1 align="center">AgentDesk</h1>

<p align="center"><strong>A local-first memory for Claude Code, Codex, OpenCode and Antigravity.</strong></p>

<p align="center">
  Keep using your coding agents exactly as you do today. AgentDesk keeps one continuous, cited understanding of your project across agents, sessions, branches and terminals.
</p>

<p align="center">
  <a href="#try-it">Try it</a> · <a href="#how-it-works">How it works</a> · <a href="#project-memory">Memory</a> · <a href="#command-line">CLI</a> · <a href="#development">Development</a>
</p>

## Why

When you work with several coding agents, you become the integration layer between them:

- Claude researches an architecture, and Codex never learns what it found.
- One agent tries an approach that fails, and another repeats it the next day.
- You have five worktrees open and lose track of what is happening where.
- Every new session starts with explaining the feature, requirements and progress again.
- Requirements are scattered across Jira, Slack, Confluence, GitHub and your own notes.

AgentDesk takes over that coordination work. It is not a chat client and not an agent runner: your agents stay in your terminal.

## Try it

Requires **Bun 1.4+**, **Node.js 22+** and **Git** ([mise.toml](mise.toml) pins both runtimes).

```bash
git clone https://github.com/bmz1/agentdesk.git
cd agentdesk
bun install --frozen-lockfile
bun run build
bun run dev:daemon
```

Put the compiled CLI (`apps/cli/dist/agentdesk`) on your `PATH`, then in the repository you want to work on:

```bash
agentdesk init          # register the repo and install project-local hooks
agentdesk intake "Goal: add retries to payments. See PAY-13 and https://github.com/acme/pay/pull/42"
agentdesk ui            # print the URL of the browser companion
```

Start `claude`, `codex`, `opencode` or `agy` in that repository as usual. Each session starts with `.agentdesk/context.md`, and its work is digested back into the project when it compacts or ends.

To try it without provider calls, register the project in the companion and pick the `mock` harness, which also runs its Steward.

## How it works

```
 your terminals: claude · codex · opencode · agy
   │  project-local hooks (SessionStart, PreCompact, SessionEnd)   ▲ .agentdesk/context.md
   ▼                                                                │ agentdesk research | show | timeline
 AgentDesk daemon (127.0.0.1:4317, SQLite)
   ├─ deterministic layer: Git and worktree state, transcript deltas, context compiler (no tokens)
   └─ Steward: a read-only headless run of your own harness, using your own MCPs
        jobs: assemble · digest · reconcile · consolidate · refresh_sources · compare · decompose
   │ HTTP + SSE
   ▼
 Companion lens in your browser: mind map, timeline, research vault, variant compare, context preview
```

- **`agentdesk init`** writes hooks only inside the repository (`.claude/settings.local.json`, `.codex/hooks.json`, `.opencode/plugins/agentdesk.ts`, `.agents/hooks.json`) and excludes them and `.agentdesk/` through `.git/info/exclude`. Nothing in `~/` changes.
- **Intake.** Paste goals, ticket keys, links and notes into the companion's context bar or `agentdesk intake`. The Steward `assemble` job reads the references through the MCP servers your harness already has, pins them as sources, and seeds the brief, tasks and cited findings.
- **Digest.** On `PreCompact`, `SessionEnd` or `agentdesk sync`, the Steward reads only the new part of the transcript and records findings, decisions and dead ends. Trivial turns are skipped, and digests default to a small model.
- **Reconcile.** `agentdesk sync` also checks remaining tasks against Git and the project's test command.
- **Refresh and drift.** `agentdesk refresh` (or **Refresh** on the research page) re-reads pinned tickets, docs, threads and PRs through your harness's MCPs. Nothing polls in the background. When a source changed in a way that affects the work, AgentDesk records a `source_drifted` event, shows a drift alert in the companion and in context.md, and the Steward may update tasks and requirements. Acknowledge the alert once you have adjusted.
- **Variants.** Fork a node into sibling variants (`agentdesk fork`), each in its own worktree from the same base. `agentdesk launch` opens a harness in a node's worktree with session attribution, `agentdesk decide` records why a variant won, was parked or was a dead end, and `agentdesk compare` asks the Steward for a side-by-side trade-off matrix next to each variant's diff. `agentdesk decompose` breaks a goal into dependency-linked tasks.
- **context.md** is regenerated per worktree, at most 3,200 characters: the brief, the worktree's focus, what landed and what is in flight, current findings, dead ends, unblocked tasks and pinned sources.

The Steward runs in plan or read-only mode and returns a validated JSON patch. A rejected reference rolls the whole patch back.

## Project memory

Memory is built to stay accurate over months of sessions. See [docs/memory.md](docs/memory.md) for the full design.

- **Itemized brief.** The brief is a list of items. The Steward adds, updates or removes single items and marks items that helped or misled an agent, instead of rewriting a summary that loses detail each time.
- **Findings with history.** A newer finding supersedes an older one with `valid_from`, `invalidated_at` and `superseded_by`, so you can see what the project believed last week and why it changed.
- **Content-based staleness.** Citations store a hash of the cited lines. Branch switches and editor saves that leave the text unchanged do not flag research; edited or deleted code does.
- **Consolidation.** A cheap `consolidate` job merges near-duplicate findings, re-checks stale ones against the code, drops brief items marked harmful and collapses old timeline entries. It runs every 10 digests, when a project goes idle, or on `agentdesk consolidate`.
- **Staged recall.** context.md shows short refs such as `[r:7c8d9e]`. Agents search, read the timeline, then open one item with its citations and history using `agentdesk show r:7c8d9e`, or the same tools over MCP with `agentdesk mcp`.

AgentDesk does not index code structure. Citations can name a symbol next to a file and line, so a code indexer such as codebase-memory-mcp can take it from there.

## Command line

```bash
agentdesk init [--harness claude|codex|opencode|antigravity|all]
agentdesk intake "<notes and links>"        # or pipe text in
agentdesk brief                             # the context.md for this worktree
agentdesk research "<query>" [--history]
agentdesk timeline --limit 10 [--all]
agentdesk show <r:…|b:…|n:…>
agentdesk note "<finding>" --cite src/a.ts:12 [--supersedes r:…]
agentdesk pin PAY-13 | <url> [--kind jira|confluence|slack|github|linear|url]
agentdesk pin --note "<pasted text>"
agentdesk source [ref] [--ack]             # list sources, show one, acknowledge drift
agentdesk refresh [ref...]                  # re-read pinned sources and flag drift
agentdesk fork <node> --title "Variant B" [--from <branch>]
agentdesk launch <node> [--harness codex] [--print-cmd] [--terminal "<template with {cwd} {cmd}>"]
agentdesk decide <node> --winner | --park "<reason>" | --dead-end "<reason>"
agentdesk compare <node> <node> [...]
agentdesk decompose <node>
agentdesk sync                              # digest new activity, reconcile, sync Beads tasks
agentdesk consolidate
agentdesk mcp                               # stdio MCP server: search, timeline, get, brief
agentdesk ui
```

Add `--json` to any command for machine-readable output. `agentdesk --help` lists exit codes, and `agentdesk skill` prints the instructions agents receive.

## Optional: Beads

If the repository has a `.beads/` directory and `bd` (or `br`) is on your `PATH`, AgentDesk mirrors Beads issues into the map as tasks with their dependencies. When the Steward decomposes a goal or reconciles finished work, it writes the change back with `bd create`, `bd close` and `bd dep add`, so agents running `bd ready` see it right away. Research, sources, sessions and the timeline never go into `.beads/`. Set the project's `beadsMode` to `off` to turn this off, or to `enabled` to make a missing `bd` an error. See [docs/architecture.md](docs/architecture.md#optional-beads-integration).

## What runs locally

The daemon listens on `127.0.0.1` only and requires a per-install token for every API call. It stores projects, findings, sources, sessions and the timeline in SQLite under `~/.agentdesk`. Steward runs use your installed harness and its provider configuration, so they may incur provider charges. Antigravity Steward runs use the local `agy` binary in plan mode with write, command and MCP tools denied. See [docs/security.md](docs/security.md).

## Development

| Area | Location |
| --- | --- |
| Effect services, Hono API, Steward and context compiler | [apps/daemon](apps/daemon) |
| CLI, hooks and MCP server | [apps/cli](apps/cli) |
| Browser companion (Vite, React, TanStack) | [apps/web](apps/web) |
| Contracts, SQLite schema, Git and harness adapters | [packages](packages) |

```bash
bun run format:check
bun run lint
bun run typecheck
bun run test
bun run build
bun run e2e        # browser walkthrough against an isolated daemon and the mock Steward
```

[REWRITE.md](REWRITE.md) holds the product plan and roadmap, [HANDOFF.md](HANDOFF.md) the current state, and [AGENTS.md](AGENTS.md) the conventions for contributors and coding agents.
