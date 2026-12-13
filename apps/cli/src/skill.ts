import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

/**
 * Project-local skill stub pointing back at `agentdesk skill` so instructions always match
 * the installed AgentDesk version.
 */
export const SKILL_FILE = `---
name: agentdesk
description: Recall compiled project context, cited research findings, timeline events, and remaining tasks across Claude Code, Codex, OpenCode, and Antigravity sessions.
---

Run \`agentdesk skill\` and follow the instructions it prints. They match the installed AgentDesk version.
`

export const INSTRUCTIONS = `# Using AgentDesk from a coding harness

AgentDesk is a local extension that maintains cross-harness feature state (living brief,
cited research vault, POC variants, dead ends, timeline, and remaining tasks) and compiles
\`.agentdesk/context.md\` for your working tree.

Always pass --json when parsing output.

## Recall in stages

context.md is a short index. Items carry short refs: [b:…] brief item, [r:…] finding,
[n:…] task, decision or dead end. Search, check the timeline, then open one item:

  agentdesk research [query] [--history]   search findings (stale, superseded marked)
  agentdesk timeline --limit 10 [--all]    recent events, newest first
  agentdesk show <ref>                     one item with citations and every version

Before trying an approach, check "Tried & Rejected". If a finding is marked stale, read
its citations before relying on it.

## Commands

  agentdesk intake "<context>"   save notes or links and request assembly
  agentdesk brief         current worktree context (generated, read only)
  agentdesk note "<finding>" --cite <file:line> [--supersedes r:…]
  agentdesk pin <ref> | --note "<text>"   pin a Jira key, link or note
  agentdesk source [ref] [--ack]          list sources, show one, acknowledge drift
  agentdesk refresh [ref...]   re-read pinned sources and flag drift
  agentdesk sync           digest and reconcile on explicit request
  agentdesk consolidate   merge duplicates, re-check stale findings, summarize old events
  agentdesk mcp           serve search, timeline and show as an MCP server on stdio
  agentdesk status        daemon info
  agentdesk projects      registered projects (id, key, repo path)
  agentdesk ui            print the local Companion Lens URL
  agentdesk events        stream live daemon notices as NDJSON
  agentdesk skill         print these instructions

## Exit codes

  0 ok · 1 failed · 2 bad command line · 3 target missing or ambiguous
  4 daemon unreachable · 130 interrupted
`

export interface SetupOptions {
  /** Install into `<dir>/agentdesk/SKILL.md` instead of project-local `.claude/skills`. */
  readonly dir?: string
  readonly cwd?: string
}

export const skillPath = (opts: SetupOptions = {}) => {
  const root = opts.dir ?? join(opts.cwd ?? process.cwd(), ".claude", "skills")
  return join(root, "agentdesk", "SKILL.md")
}

export const installSkill = (opts: SetupOptions = {}) => {
  const path = skillPath(opts)
  const current = existsSync(path) ? readFileSync(path, "utf8") : undefined
  if (current === SKILL_FILE) return { path, changed: false }
  mkdirSync(join(path, ".."), { recursive: true })
  writeFileSync(path, SKILL_FILE)
  return { path, changed: true }
}

export const skillStatus = (opts: SetupOptions = {}) => {
  const path = skillPath(opts)
  if (!existsSync(path)) return { path, installed: false, current: false }
  return { path, installed: true, current: readFileSync(path, "utf8") === SKILL_FILE }
}
