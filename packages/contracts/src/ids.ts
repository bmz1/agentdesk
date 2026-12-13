import { Schema } from "effect"

export const HarnessId = Schema.Literals(["claude", "codex", "opencode", "antigravity", "mock"])
export type HarnessId = typeof HarnessId.Type

export const GitProvider = Schema.Literals(["github", "gitlab", "none"])
export type GitProvider = typeof GitProvider.Type

export const ProjectStatus = Schema.Literals(["active", "paused", "done"])
export type ProjectStatus = typeof ProjectStatus.Type

export const PermissionMode = Schema.Literals(["ask", "accept_edits", "auto", "plan", "unrestricted"])
export type PermissionMode = typeof PermissionMode.Type

export const ApprovalDecision = Schema.Literals(["allow", "deny"])
export type ApprovalDecision = typeof ApprovalDecision.Type

export const BeadsMode = Schema.Literals(["off", "auto", "enabled"])
export type BeadsMode = typeof BeadsMode.Type

export const NodeKind = Schema.Literals(["goal", "exploration", "variant", "task", "decision", "dead_end"])
export type NodeKind = typeof NodeKind.Type

export const NodeStatus = Schema.Literals(["open", "active", "ready", "merged", "parked", "dead_end", "done"])
export type NodeStatus = typeof NodeStatus.Type

export const EdgeRelation = Schema.Literals(["parent", "depends_on", "blocks", "forked_from", "supersedes", "informs"])
export type EdgeRelation = typeof EdgeRelation.Type

export const CitationKind = Schema.Literals(["file", "commit", "url", "session", "source", "memory"])
export type CitationKind = typeof CitationKind.Type

export const IntakeStatus = Schema.Literals(["pending", "processing", "assembled", "failed"])
export type IntakeStatus = typeof IntakeStatus.Type

export const SourceKind = Schema.Literals(["jira", "confluence", "slack", "github", "linear", "url", "note"])
export type SourceKind = typeof SourceKind.Type

export const ObservedSessionState = Schema.Literals(["active", "idle", "ended"])
export type ObservedSessionState = typeof ObservedSessionState.Type

export const TimelineEventKind = Schema.Literals([
  "intake_submitted",
  "context_assembled",
  "source_synced",
  "source_drifted",
  "session_started",
  "session_digested",
  "research_captured",
  "variant_forked",
  "variant_decided",
  "commit_landed",
  "task_updated",
  "tasks_synced",
  "context_compiled",
  "steward_run",
  "brief_updated",
  "research_superseded",
  "research_retired",
  "memory_consolidated",
  "timeline_summarized",
  "source_pinned",
  "drift_acknowledged",
  "variants_compared"
])
export type TimelineEventKind = typeof TimelineEventKind.Type

export const TimelineActor = Schema.Literals(["user", "steward", "hook", "git"])
export type TimelineActor = typeof TimelineActor.Type

export const StewardJobKind = Schema.Literals(["assemble", "refresh_sources", "digest", "reconcile", "consolidate", "decompose", "compare"])
export type StewardJobKind = typeof StewardJobKind.Type

export const StewardTrigger = Schema.Literals([
  "intake",
  "manual",
  "scheduled_refresh",
  "hook_precompact",
  "hook_stop",
  "hook_session_end",
  "git_commit",
  "cli",
  "idle",
  "digest_count"
])
export type StewardTrigger = typeof StewardTrigger.Type

export const StewardRunStatus = Schema.Literals(["queued", "running", "completed", "failed", "cancelled"])
export type StewardRunStatus = typeof StewardRunStatus.Type

export const HookEventKind = Schema.Literals(["session_start", "pre_compact", "stop", "session_end", "git_commit"])
export type HookEventKind = typeof HookEventKind.Type

/** Prefixes of the short references (`r:1a2b3c`) that context.md and the CLI use for memory items. */
export const MemoryRefKind = Schema.Literals(["b", "r", "n"])
export type MemoryRefKind = typeof MemoryRefKind.Type
export const SHORT_REF_LENGTH = 6
/** `r:1a2b3c`: a stable, prefix-resolvable reference to a brief item (b), research item (r) or node (n). */
export const shortRef = (kind: MemoryRefKind, id: string) => kind + ":" + id.replace(/-/g, "").slice(0, SHORT_REF_LENGTH)
