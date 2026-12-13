# Repository Guidelines

## Project Structure & Module Organization

AgentDesk is a Bun workspace: a local Node.js daemon built with Effect, a CLI, and a browser companion. See [REWRITE.md](REWRITE.md) for the product plan and [docs/memory.md](docs/memory.md) for the memory model.

- `apps/daemon/src`: Hono HTTP/SSE transport, Effect services (projects, graph, research, brief, Steward, context compiler, observer) and runtime layers.
- `apps/cli/src`: the `agentdesk` command line client, harness hooks and the stdio MCP server (stable exit codes).
- `apps/web/src`: the browser companion (Vite, React, TanStack Router and Query) served by the daemon.
- `packages/`: shared contracts, SQLite schema and migrations, harness adapters and Git operations.
- Tests live in each package's `test/` directory; the browser walkthrough is `apps/web/e2e/lens.cjs`.

## Build, Test, and Development Commands

Use Bun 1.4+ and Node.js 22+ (see `mise.toml`).

- `bun install`: install workspace dependencies.
- `bun run dev:daemon`: start the daemon with source watching.
- `bun run dev:web`: run the companion against a daemon.
- `bun run format` / `bun run format:check`: format with oxfmt or verify.
- `bun run lint`, `bun run typecheck`, `bun run test`, `bun run build`: oxlint, workspace typechecks, Vitest and production builds; these and `format:check` are the CI checks.
- `bun run e2e`: after `bun run build`, drive the companion in Chromium against an isolated daemon and the mock Steward.

## Coding Style & Naming Conventions

Use strict TypeScript, ES modules, two-space indentation, double quotes, and no semicolons; run `bun run format` before committing. Use kebab-case filenames, PascalCase React components, and camelCase functions. `oxfmt` (`.oxfmtrc.json`, 140 columns) formats the code and `oxlint` (`.oxlintrc.json`) lints the workspace and enforces React hook rules in the renderer.

In React, derive values during render and handle user actions in event handlers. In `apps/web/src`, `useState` and `useEffect` are lint errors: use `useReducer`, TanStack Query, Zustand and `useSyncExternalStore`.

Keep HTTP handlers thin and business logic in Effect services. Define shared API schemas in `packages/contracts`. Use TanStack Query for server state and Zustand for local preferences. Add migrations; never rewrite released migrations.

## Testing Guidelines

Use Vitest and `@effect/vitest`; name tests `*.test.ts`. Run focused checks with `bunx vitest run <path>`. Cover behavior, failure paths, persistence, and permission boundaries. Steward tests use the mock harness with scripted `stewardResponse` patches; never call real providers in tests.

## Commit & Pull Request Guidelines

History uses short, descriptive commit subjects without a mandatory prefix. Describe the resulting behavior in PRs, link relevant issues, report validation, and include screenshots for UI changes. Document migrations and restart requirements. Keep credentials and local `~/.agentdesk` data out of commits; test with temporary data directories and mock harnesses.
