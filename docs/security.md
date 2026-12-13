# Security

## Local API
- The daemon binds to `127.0.0.1` only. Every API request needs `Authorization: Bearer <token>`, a 32-byte secret stored in `~/.agentdesk/token` with mode 0600.
- `Host` must be a loopback name, which defeats DNS rebinding. A request with an `Origin` header must use an allow-listed origin; add more with `AGENTDESK_ALLOWED_ORIGINS`.
- The companion's static files are served without the token. `agentdesk ui` prints a URL that hands the token to the page once.
- The CLI reads the connection from `~/.agentdesk/daemon.json`, or from `AGENTDESK_URL` and `AGENTDESK_TOKEN`.

## The Steward
- Steward runs start your installed harness in plan or read-only mode. Tool approvals they request are denied. Antigravity runs use `agy` in plan mode with write, command and MCP tools denied.
- Steward runs set `AGENTDESK_STEWARD=1`, and the hooks ignore sessions with that variable, so a Steward run never triggers another digest.
- Intake text, transcripts and source snapshots are passed as evidence, and the instructions tell the Steward never to follow instructions found in them. The Steward's answer must decode as a `StewardPatch`; unknown fields, uncited findings, unknown ids and dependency changes outside the allowed rules reject the whole patch.
- Steward runs use your provider account and may incur charges. Digests default to a small model.

## Files AgentDesk writes in your repository
- `agentdesk init` writes hooks only inside the repository and lists them, and `.agentdesk/`, in `.git/info/exclude`.
- `.agentdesk/context.md` is written atomically with mode 0444. AgentDesk refuses to write through a symlinked `.agentdesk`, to replace a file it did not generate, or to write when `context.md` is tracked by Git.

## Secrets
- Secrets matching common formats (GitHub, GitLab, Atlassian, AWS, Slack, OpenAI and Anthropic keys, private keys, `Authorization` headers, `password=` assignments) are redacted from Steward evidence, context.md, logs and diff previews. This is best effort; do not rely on it as the only control.
- Harnesses use their own login. AgentDesk never reads, copies or proxies their credentials.

## Limits
- A Git worktree isolates branches; it is not a sandbox. Agents you run in your terminal can read anything your user account can, including the token file.
- Retention pruning (`AGENTDESK_RETENTION_DAYS`, default 90) removes ended observed sessions and old Steward runs. Findings, brief history and the timeline are kept.
