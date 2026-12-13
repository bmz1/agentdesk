import { Schema } from "effect"
import { RateLimitWindow } from "./agent-events"
import {
  BeadsMode,
  EdgeRelation,
  GitProvider,
  HarnessId,
  HookEventKind,
  NodeKind,
  NodeStatus,
  ProjectStatus,
  SourceKind,
  StewardJobKind
} from "./ids"
import { BriefOp, Citation, HarnessDefaults } from "./models"

/** Request bodies validated at the HTTP boundary. */

export const CreateProjectBody = Schema.Struct({
  initialContext: Schema.optional(Schema.NonEmptyString),
  name: Schema.NonEmptyString,
  key: Schema.optional(Schema.String),
  repoPath: Schema.NonEmptyString,
  defaultBranch: Schema.optional(Schema.String),
  gitProvider: Schema.optional(GitProvider),
  defaultHarness: Schema.optional(HarnessId),
  stewardHarness: Schema.optional(Schema.NullOr(HarnessId)),
  stewardModel: Schema.optional(Schema.NullOr(Schema.String)),
  beadsMode: Schema.optional(BeadsMode),
  testCommand: Schema.optional(Schema.NullOr(Schema.String)),
  setupCommand: Schema.optional(Schema.NullOr(Schema.String)),
  brief: Schema.optional(Schema.String)
})
export type CreateProjectBody = typeof CreateProjectBody.Type

export const UpdateProjectBody = Schema.Struct({
  name: Schema.optional(Schema.NonEmptyString),
  repoPath: Schema.optional(Schema.NonEmptyString),
  defaultBranch: Schema.optional(Schema.String),
  gitProvider: Schema.optional(GitProvider),
  defaultHarness: Schema.optional(HarnessId),
  stewardHarness: Schema.optional(Schema.NullOr(HarnessId)),
  stewardModel: Schema.optional(Schema.NullOr(Schema.String)),
  beadsMode: Schema.optional(BeadsMode),
  testCommand: Schema.optional(Schema.NullOr(Schema.String)),
  setupCommand: Schema.optional(Schema.NullOr(Schema.String)),
  brief: Schema.optional(Schema.String),
  status: Schema.optional(ProjectStatus)
})
export type UpdateProjectBody = typeof UpdateProjectBody.Type

export const CreateIntakeBody = Schema.Struct({
  rawInput: Schema.NonEmptyString,
  /** When false, stores the intake without immediately dispatching Steward `assemble`. */
  assemble: Schema.optional(Schema.Boolean)
})
export type CreateIntakeBody = typeof CreateIntakeBody.Type

export const CreateNodeBody = Schema.Struct({
  outcomeReason: Schema.optional(Schema.NullOr(Schema.String)),
  kind: NodeKind,
  title: Schema.NonEmptyString,
  summary: Schema.optional(Schema.String),
  status: Schema.optional(NodeStatus),
  parentId: Schema.optional(Schema.NullOr(Schema.String)),
  harness: Schema.optional(Schema.NullOr(HarnessId)),
  externalRef: Schema.optional(Schema.NullOr(Schema.String))
})
export type CreateNodeBody = typeof CreateNodeBody.Type

export const UpdateNodeBody = Schema.Struct({
  title: Schema.optional(Schema.NonEmptyString),
  summary: Schema.optional(Schema.String),
  status: Schema.optional(NodeStatus),
  outcomeReason: Schema.optional(Schema.NullOr(Schema.String)),
  harness: Schema.optional(Schema.NullOr(HarnessId)),
  sortOrder: Schema.optional(Schema.Number)
})
export type UpdateNodeBody = typeof UpdateNodeBody.Type

export const CreateEdgeBody = Schema.Struct({
  fromNodeId: Schema.NonEmptyString,
  toNodeId: Schema.NonEmptyString,
  relation: EdgeRelation
})
export type CreateEdgeBody = typeof CreateEdgeBody.Type

export const ForkNodeBody = Schema.Struct({
  title: Schema.NonEmptyString,
  /** Base the new worktree on this branch or commit instead of the source node's base. */
  from: Schema.optional(Schema.NonEmptyString),
  summary: Schema.optional(Schema.String),
  harness: Schema.optional(Schema.NullOr(HarnessId))
})
export type ForkNodeBody = typeof ForkNodeBody.Type

export const DecideNodeBody = Schema.Struct({
  outcome: Schema.Literals(["winner", "park", "dead_end"]),
  reason: Schema.optional(Schema.String)
})
export type DecideNodeBody = typeof DecideNodeBody.Type

export const LaunchNodeBody = Schema.Struct({ harness: Schema.optional(HarnessId) })
export type LaunchNodeBody = typeof LaunchNodeBody.Type

export const CreateResearchBody = Schema.Struct({
  nodeId: Schema.optional(Schema.NullOr(Schema.String)),
  title: Schema.NonEmptyString,
  finding: Schema.NonEmptyString,
  citations: Schema.NonEmptyArray(Citation),
  sourceHarness: Schema.optional(Schema.NullOr(HarnessId)),
  sourceSessionId: Schema.optional(Schema.NullOr(Schema.String)),
  /** Current findings (ids or `r:` refs) this one replaces. They keep their history with an end date. */
  supersedes: Schema.optional(Schema.Array(Schema.NonEmptyString))
})
export type CreateResearchBody = typeof CreateResearchBody.Type

export const RetireResearchBody = Schema.Struct({ reason: Schema.NonEmptyString })
export type RetireResearchBody = typeof RetireResearchBody.Type

export const BriefOpsBody = Schema.Struct({ ops: Schema.NonEmptyArray(BriefOp) })
export type BriefOpsBody = typeof BriefOpsBody.Type

export const CreateSourceBody = Schema.Struct({
  kind: SourceKind,
  title: Schema.optional(Schema.String),
  ref: Schema.NonEmptyString,
  summary: Schema.optional(Schema.String),
  rawSnapshot: Schema.optional(Schema.String)
})
export type CreateSourceBody = typeof CreateSourceBody.Type

export const AttachSessionBody = Schema.Struct({ nodeId: Schema.NullOr(Schema.NonEmptyString) })

export const HookIngestBody = Schema.Struct({
  harness: HarnessId,
  event: HookEventKind,
  cwd: Schema.NonEmptyString,
  externalSessionId: Schema.optional(Schema.String),
  branch: Schema.optional(Schema.String),
  transcriptPath: Schema.optional(Schema.String),
  projectId: Schema.optional(Schema.String),
  nodeId: Schema.optional(Schema.String),
  payload: Schema.optional(Schema.Unknown)
})
export type HookIngestBody = typeof HookIngestBody.Type

export const TriggerStewardBody = Schema.Struct({
  job: StewardJobKind,
  nodeId: Schema.optional(Schema.NullOr(Schema.String)),
  compareNodeIds: Schema.optional(Schema.Array(Schema.String)),
  /** For refresh_sources: the sources to re-read (ids or refs). Default: every pinned reference. */
  sourceRefs: Schema.optional(Schema.Array(Schema.NonEmptyString)),
  harness: Schema.optional(HarnessId),
  model: Schema.optional(Schema.String)
})
export type TriggerStewardBody = typeof TriggerStewardBody.Type

export const ApiErrorBody = Schema.Struct({
  error: Schema.String,
  message: Schema.String,
  details: Schema.optional(Schema.Unknown)
})
export type ApiErrorBody = typeof ApiErrorBody.Type

/** Live change notifications sent over `GET /events`. */
export const ChangeNotice = Schema.Struct({
  topic: Schema.Literals([
    "projects",
    "graph",
    "research",
    "intakes",
    "sources",
    "sessions",
    "timeline",
    "steward",
    "context",
    "brief",
    "comparisons",
    "settings",
    "limits"
  ]),
  projectId: Schema.optional(Schema.String),
  nodeId: Schema.optional(Schema.String),
  limits: Schema.optional(Schema.suspend(() => HarnessRateLimits))
})
export type ChangeNotice = typeof ChangeNotice.Type

/** The latest subscription rate limits a harness reported (`GET /limits`). */
export const HarnessRateLimits = Schema.Struct({
  harness: HarnessId,
  windows: Schema.Array(RateLimitWindow),
  limited: Schema.Boolean,
  updatedAt: Schema.String
})
export type HarnessRateLimits = typeof HarnessRateLimits.Type

export const UpdateHarnessSettingsBody = Schema.Struct({
  defaultHarness: Schema.optional(HarnessId),
  harnesses: Schema.optional(
    Schema.Struct({
      claude: Schema.optional(HarnessDefaults),
      codex: Schema.optional(HarnessDefaults),
      opencode: Schema.optional(HarnessDefaults),
      antigravity: Schema.optional(HarnessDefaults),
      mock: Schema.optional(HarnessDefaults)
    })
  )
})
export type UpdateHarnessSettingsBody = typeof UpdateHarnessSettingsBody.Type
