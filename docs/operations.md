# Operations

## Install

```bash
bun install --frozen-lockfile
bun run build      # apps/web/dist, apps/daemon/dist/main.js, apps/cli/dist/agentdesk
```

Run the daemon with `bun run dev:daemon` while developing, or `node apps/daemon/dist/main.js`. Put `apps/cli/dist/agentdesk` on the `PATH` your harnesses use, because their hooks call it.

### Persistence

To keep the daemon running across logins, install the per-user service:

```bash
cd apps/daemon
bun run install-service              # macOS launchd or Linux systemd --user
bun run install-service --uninstall
```

The service runs with `AGENTDESK_PERSISTENT=1`.

## Harnesses

| Harness | Install | Login |
| --- | --- | --- |
| Claude Code | `npm i -g @anthropic-ai/claude-code` | `claude` |
| Codex | `npm i -g @openai/codex` | `codex login` |
| OpenCode | `npm i -g opencode-ai` | `opencode auth login` |
| Antigravity | the `agy` binary | interactive login |

The companion's settings page shows what the daemon detects. Use each harness with its official login, in your own user context, and only with providers your organization approves for the code involved.

## Configuration (environment variables)

| Variable | Default | Meaning |
| --- | --- | --- |
| `AGENTDESK_HOME` | `~/.agentdesk` | Data directory (database, token, worktrees, logs) |
| `AGENTDESK_PORT` | `4317` | API port (`0` picks a free port) |
| `AGENTDESK_RETENTION_DAYS` | `90` | Retention for ended observed sessions and Steward runs |
| `AGENTDESK_CONSOLIDATE_AFTER_DIGESTS` | `10` | Run `consolidate` after this many digests (`0` disables) |
| `AGENTDESK_CONSOLIDATE_IDLE_MINUTES` | `30` | Run `consolidate` when a project with new digests is idle this long (`0` disables) |
| `AGENTDESK_ALLOWED_ORIGINS` | none | Extra allowed UI origins, comma-separated |
| `AGENTDESK_WEB_DIR` | built `apps/web/dist` | Companion bundle to serve |
| `AGENTDESK_SANDBOX_CMD` | unset | Command prefix confining harness processes (JSON array) |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | unset | OTLP/HTTP collector base URL; enables trace export |

## Files

```
~/.agentdesk/
  agentdesk.db (+ -wal/-shm)   SQLite in WAL mode
  token, daemon.json, daemon.lock
  worktrees/                   worktrees AgentDesk allocates for nodes
  daemon.log                   JSON lines, redacted
<repo>/.agentdesk/context.md   generated per worktree, read only, Git-excluded
```

## Migrations

Migrations run when the daemon starts. Migration 4 (`itemized_memory`) splits each existing brief into one brief item, starts every finding's validity at its creation time, and replaces file metadata stamps with content hashes. Existing findings get their hash baseline on the first staleness check, so restart the daemon before relying on stale flags.

## Troubleshooting

- *"Another AgentDesk daemon is already using …"*: a daemon already runs for this data directory. Check `daemon.json` for its pid.
- *A harness shows "not installed"*: the daemon's `PATH` differs from your shell's. Start the daemon from your shell or set the service's `PATH`.
- *No digests happen*: check that `agentdesk` is on the harness's `PATH` and that `agentdesk init` ran in that checkout. Trivial turns (fewer than two assistant turns without tool activity) are skipped by design.
