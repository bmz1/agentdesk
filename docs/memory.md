# Project memory

AgentDesk keeps a small, cited memory per project and hands agents a short index of it. This page describes how that memory is stored, kept current and retrieved, and which ideas from published memory systems it borrows. The schema lives in [packages/db/src/migrations.ts](../packages/db/src/migrations.ts) (migration 4, `itemized_memory`).

## What is stored

| Kind | Ref | Table | What it holds |
| --- | --- | --- | --- |
| Brief item | `b:1a2b3c` | `brief_items` | One goal, requirement or constraint of the project. |
| Finding | `r:1a2b3c` | `research_items` | A factual statement with at least one citation. |
| Node | `n:1a2b3c` | `project_nodes` | A task, exploration, variant, decision or dead end. |
| Event | `#123` | `timeline_events` | Something that happened: a digest, a commit, a superseded finding. |

A ref is a kind prefix and the first six hex characters of the id. Every API and CLI entry point accepts a ref, a full id or an unambiguous id prefix of four or more characters.

## The brief is a list of items

The Living Brief used to be one string that the Steward replaced on every digest. Repeated full rewrites by a model tend to drift toward generic text and drop detail (the ACE paper calls this *context collapse*). The brief is now a list of items, and a Steward patch edits single items:

```json
{ "briefOps": [
  { "op": "add", "text": "Payments retry at most once" },
  { "op": "update", "id": "b:1a2b3c", "text": "Ship v2 by March" },
  { "op": "remove", "id": "b:9f8e7d", "reason": "Dropped after the API review" },
  { "op": "mark", "id": "b:4d5e6f", "verdict": "harmful" }
] }
```

- `mark` records whether an item helped or misled the agent in the session being digested. Consolidation removes items reported harmful at least twice and more often than helpful, and context.md lists such items last so the size cap drops them first.
- Removed items keep their row (`removed_at`, `removed_reason`), and every change is a `brief_updated` timeline event that cites the item, so `agentdesk show b:…` shows how it changed.
- `projects.brief` remains as the rendered text of the current items, so existing readers keep working. When a person edits the brief as text (`PATCH /projects/:id`), unchanged lines keep their item ids and counters; other lines become adds and removes.

## Findings have validity windows

A finding is never overwritten. Each row carries:

- `valid_from`: when the project started believing it.
- `invalidated_at`, `invalidation_reason`: when and why it stopped.
- `superseded_by`: the finding that replaced it, if any.
- `verified_at`: when a Steward last re-checked it against the code.

A Steward patch replaces findings with `upsertResearch[].supersedes`, ends them with `retireResearch`, and re-confirms them with `confirmResearch`. A digest that returns a finding with the same title and node as a current one supersedes it, or re-confirms it when nothing changed. A person's edit (`PUT /projects/:id/research/:ref`) also records a new version. Lists and context.md show current findings; `?history=1`, `agentdesk research --history` and `agentdesk show r:…` show every version, which answers "why did we believe X last week?". Deleting a finding remains possible for mistakes, and removes that version only.

## Staleness follows content, not file metadata

The old check compared each cited file's mtime, size and inode, which changed on branch switches, atomic editor saves and some Git operations even when the text did not. Now:

- Each file citation stores a hash of the cited lines (`path:12`, `path:12-20`, `path#L12-L20`), or of the whole file when no line is given. Trailing whitespace and line endings are ignored.
- A finding is stale while any cited region differs. If the cited lines moved within the file, a window with the same hash anywhere in the file still counts as a match.
- A deleted cited file makes the finding stale. A file missing when the finding was recorded gets its baseline when it appears.
- `stale` is derived on every check, not latched: switching back to a branch where the cited text exists makes the finding current again.
- Hashes are cached per file by mtime, size and inode, so unchanged files are not reread.

Stale findings stay out of context.md until a Steward re-confirms, corrects or retires them.

## Consolidation

`consolidate` is a cheap Steward job that tidies memory in the background, in the spirit of Letta's sleep-time agents:

- **Duplicates.** The daemon groups current findings whose title and text share at least half their words, and asks the Steward to merge true duplicates into one finding that supersedes them.
- **Stale findings.** The Steward reads the cited code and confirms, corrects (supersedes) or retires each one.
- **Brief.** Harmful items are removed deterministically; the Steward may merge overlapping items.
- **Timeline.** Events older than the newest 40 can be collapsed into a `timeline_summarized` event. Collapsed events keep their rows (`summary_id`) and appear with `?all=1` or `agentdesk timeline --all`.

Consolidation cannot change the graph, and only consolidation may summarize the timeline. It runs:

- on demand: `agentdesk consolidate` or `POST /projects/:id/steward {"job":"consolidate"}`;
- after every `AGENTDESK_CONSOLIDATE_AFTER_DIGESTS` completed digests (default 10, 0 disables);
- when a project with new digests has had no session activity for `AGENTDESK_CONSOLIDATE_IDLE_MINUTES` (default 30, 0 disables).

## Retrieval in stages

context.md is the index, capped at 3,200 characters. It lists items with their refs:

```markdown
## Living Brief
- Ship v2 by March [b:1a2b3c]
## Key Research & Decisions
- Payments retry once on timeout (src/pay/retry.ts:40) [r:7c8d9e]
```

Agents then drill down in three steps, the search → timeline → details pattern from claude-mem:

| Step | CLI | HTTP | MCP tool |
| --- | --- | --- | --- |
| Search findings | `agentdesk research "<query>" [--history]` | `GET /projects/:id/research?q=` | `agentdesk_search` |
| Recent changes | `agentdesk timeline --limit 10 [--all]` | `GET /projects/:id/timeline` | `agentdesk_timeline` |
| One item | `agentdesk show r:7c8d9e` | `GET /projects/:id/memory/:ref` | `agentdesk_get` |

`agentdesk mcp` serves these tools, plus `agentdesk_brief`, over stdio for harnesses that cannot run shell commands. Register it in a harness's MCP settings with the command `agentdesk mcp` and the repository as working directory.

## Code structure: connect, do not index

Call graphs and symbol indexes are a separate, crowded area (for example codebase-memory-mcp and GitNexus, which re-index files when their content hash changes). AgentDesk's value is the *why*: decisions, dead ends and sources. It does not parse code. A citation may name a symbol next to its file and line:

```json
{ "kind": "file", "ref": "src/pay/retry.ts:40-52", "symbol": "retryPolicy" }
```

The symbol is stored, shown and passed to agents, so an agent with a code indexer can jump to it. Staleness still uses the cited lines. A future integration could resolve a moved symbol through such an indexer before marking the finding stale.

## Measuring whether memory helps

Published memory benchmarks disagree and mostly test chat recall. The questions that matter here are about coding sessions, and the data to answer them is already recorded:

1. **Repeated dead ends.** For each digested session, did the agent try an approach that was already a dead end node or listed under "Tried & Rejected" when the session started? Compare the session's transcript delta against the dead ends whose `created_at` precedes the session.
2. **Acting on outdated research.** Did the agent rely on a finding that was stale, or that was superseded before the session started? Brief `mark` verdicts and research supersessions in the same digest are a first signal.
3. **Replay.** Replay recorded sessions' opening prompts against a mock or cheap harness with and without context.md, and compare tool calls spent before the first relevant edit and the number of repeated dead ends.

The first two can be computed from SQLite without model calls and are the next step; replay needs recorded fixtures and a budget.

## Sources of the design

| Idea | From | Where it lives |
| --- | --- | --- |
| Itemized, incremental context updates; helpful/harmful counters | ACE (ICLR 2026) | `brief_items`, `briefOps` |
| Facts with validity windows; supersede instead of overwrite | Zep / Graphiti | `research_items.valid_from`, `invalidated_at`, `superseded_by` |
| Content hashes for change detection | codebase-memory-mcp, GitNexus | `citation_hashes` |
| Background reorganization | Letta sleep-time agents; Claude Code's reported consolidation pass | `consolidate` job |
| Staged retrieval; short index loaded at start | claude-mem; Claude Code memory files and the memory tool | context.md refs, `show`, `agentdesk mcp` |

Most public material on these systems is vendor documentation, and some benchmark claims were later revised, so AgentDesk takes design ideas from them, not rankings.
