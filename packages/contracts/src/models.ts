import { Schema } from "effect"
import {
  BeadsMode,
  CitationKind,
  EdgeRelation,
  GitProvider,
  HarnessId,
  IntakeStatus,
  NodeKind,
  NodeStatus,
  ObservedSessionState,
  PermissionMode,
  ProjectStatus,
  SourceKind,
  StewardJobKind,
  StewardRunStatus,
  StewardTrigger,
  TimelineActor,
  TimelineEventKind
} from "./ids"

const NullableString = Schema.NullOr(Schema.String)

export const Project = Schema.Struct({
  id: Schema.String,
  key: Schema.String,
  name: Schema.String,
  repoPath: Schema.String,
  defaultBranch: Schema.String,
  gitProvider: GitProvider,
  defaultHarness: HarnessId,
  stewardHarness: Schema.NullOr(HarnessId),
  stewardModel: NullableString,
  beadsMode: BeadsMode,
  testCommand: NullableString,
  /** Shell script run once in every new worktree (install dependencies, copy .env, …). */
  setupCommand: NullableString,
  /** Living feature/project goal assembled from intakes and ongoing work. */
  brief: Schema.String,
  status: ProjectStatus,
  createdAt: Schema.String,
  updatedAt: Schema.String
})
export type Project = typeof Project.Type

export const Workspace = Schema.Struct({
  id: Schema.String,
  projectId: Schema.String,
  nodeId: NullableString,
  branch: Schema.String,
  path: Schema.String,
  baseCommit: Schema.String,
  cleanupState: Schema.Literals(["active", "retained", "removed"]),
  setupState: Schema.Literals(["pending", "done"]),
  createdAt: Schema.String
})
export type Workspace = typeof Workspace.Type

export const Citation = Schema.Struct({
  kind: CitationKind,
  ref: Schema.NonEmptyString,
  excerpt: Schema.optional(Schema.String)
})
export type Citation = typeof Citation.Type

export const ProjectNode = Schema.Struct({
  id: Schema.String,
  projectId: Schema.String,
  kind: NodeKind,
  status: NodeStatus,
  title: Schema.String,
  summary: Schema.String,
  outcomeReason: NullableString,
  workspaceId: NullableString,
  branch: NullableString,
  baseCommit: NullableString,
  headCommit: NullableString,
  harness: Schema.NullOr(HarnessId),
  externalRef: NullableString,
  verifiedAt: NullableString,
  sortOrder: Schema.Number,
  createdAt: Schema.String,
  updatedAt: Schema.String
})
export type ProjectNode = typeof ProjectNode.Type

export const NodeEdge = Schema.Struct({
  id: Schema.String,
  projectId: Schema.String,
  fromNodeId: Schema.String,
  toNodeId: Schema.String,
  relation: EdgeRelation,
  createdAt: Schema.String
})
export type NodeEdge = typeof NodeEdge.Type

export const ProjectGraph = Schema.Struct({
  projectId: Schema.String,
  nodes: Schema.Array(ProjectNode),
  edges: Schema.Array(NodeEdge),
  unblockedTaskIds: Schema.Array(Schema.String)
})
export type ProjectGraph = typeof ProjectGraph.Type

export const ResearchItem = Schema.Struct({
  id: Schema.String,
  projectId: Schema.String,
  nodeId: NullableString,
  title: Schema.String,
  finding: Schema.String,
  citations: Schema.Array(Citation),
  sourceHarness: Schema.NullOr(HarnessId),
  sourceSessionId: NullableString,
  stale: Schema.Boolean,
  createdAt: Schema.String,
  updatedAt: Schema.String
})
export type ResearchItem = typeof ResearchItem.Type

export const ProjectIntake = Schema.Struct({
  id: Schema.String,
  projectId: Schema.String,
  rawInput: Schema.String,
  status: IntakeStatus,
  stewardRunId: NullableString,
  createdAt: Schema.String,
  assembledAt: NullableString
})
export type ProjectIntake = typeof ProjectIntake.Type

export const PinnedSource = Schema.Struct({
  id: Schema.String,
  projectId: Schema.String,
  intakeId: NullableString,
  kind: SourceKind,
  title: Schema.String,
  ref: Schema.String,
  summary: Schema.String,
  rawSnapshot: Schema.String,
  snapshotHash: NullableString,
  lastSyncedAt: NullableString,
  driftDetected: Schema.Boolean,
  driftSummary: NullableString,
  createdAt: Schema.String,
  updatedAt: Schema.String
})
export type PinnedSource = typeof PinnedSource.Type

export const ObservedSession = Schema.Struct({
  id: Schema.String,
  projectId: Schema.String,
  nodeId: NullableString,
  harness: HarnessId,
  externalSessionId: Schema.String,
  cwd: Schema.String,
  branch: NullableString,
  transcriptPath: NullableString,
  state: ObservedSessionState,
  lastHookEvent: NullableString,
  lastDigestCursor: Schema.Number,
  summary: Schema.String,
  startedAt: Schema.String,
  lastActivityAt: Schema.String
})
export type ObservedSession = typeof ObservedSession.Type

export const TimelineEvent = Schema.Struct({
  id: Schema.Number,
  projectId: Schema.String,
  nodeId: NullableString,
  kind: TimelineEventKind,
  actor: TimelineActor,
  harness: Schema.NullOr(HarnessId),
  title: Schema.String,
  detail: Schema.String,
  citations: Schema.Array(Citation),
  at: Schema.String
})
export type TimelineEvent = typeof TimelineEvent.Type

export const StewardUsage = Schema.Struct({
  inputTokens: Schema.Number,
  outputTokens: Schema.Number,
  costUsd: Schema.NullOr(Schema.Number)
})
export type StewardUsage = typeof StewardUsage.Type

export const StewardRun = Schema.Struct({
  id: Schema.String,
  projectId: Schema.String,
  nodeId: NullableString,
  job: StewardJobKind,
  trigger: StewardTrigger,
  harness: HarnessId,
  model: NullableString,
  status: StewardRunStatus,
  testStatus: Schema.NullOr(Schema.Literals(["passed", "failed", "timeout"])),
  inputSummary: Schema.String,
  mutationsCount: Schema.Number,
  usage: Schema.NullOr(StewardUsage),
  error: NullableString,
  startedAt: Schema.String,
  finishedAt: NullableString
})
export type StewardRun = typeof StewardRun.Type

/** Validated structured mutation output produced by the headless Steward agent. */
export const StewardPatch = Schema.Struct({
  brief: Schema.optional(Schema.String),
  upsertSources: Schema.optional(
    Schema.Array(
      Schema.Struct({
        kind: SourceKind,
        ref: Schema.NonEmptyString,
        title: Schema.NonEmptyString,
        summary: Schema.String,
        rawSnapshot: Schema.optional(Schema.String),
        driftSummary: Schema.optional(NullableString)
      })
    )
  ),
  upsertResearch: Schema.optional(
    Schema.Array(
      Schema.Struct({
        nodeId: Schema.optional(NullableString),
        title: Schema.NonEmptyString,
        finding: Schema.NonEmptyString,
        citations: Schema.NonEmptyArray(Citation)
      })
    )
  ),
  upsertNodes: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: Schema.optional(Schema.String),
        kind: NodeKind,
        status: Schema.optional(NodeStatus),
        title: Schema.NonEmptyString,
        summary: Schema.optional(Schema.String),
        outcomeReason: Schema.optional(NullableString),
        parentId: Schema.optional(NullableString),
        externalRef: Schema.optional(NullableString)
      })
    )
  ),
  addEdges: Schema.optional(
    Schema.Array(
      Schema.Struct({
        fromNodeId: Schema.NonEmptyString,
        toNodeId: Schema.NonEmptyString,
        relation: EdgeRelation
      })
    )
  ),
  timeline: Schema.optional(
    Schema.Array(
      Schema.Struct({
        kind: TimelineEventKind,
        nodeId: Schema.optional(NullableString),
        title: Schema.NonEmptyString,
        detail: Schema.optional(Schema.String),
        citations: Schema.optional(Schema.Array(Citation))
      })
    )
  )
})
export type StewardPatch = typeof StewardPatch.Type

export const CompiledContext = Schema.Struct({
  projectId: Schema.String,
  nodeId: NullableString,
  branch: NullableString,
  content: Schema.String,
  charCount: Schema.Number,
  updatedAt: Schema.String
})
export type CompiledContext = typeof CompiledContext.Type

export const HarnessModel = Schema.Struct({
  /** Value passed to the harness (alias, model id, or `provider/model` for OpenCode). */
  id: Schema.String,
  label: Schema.String,
  /** Upstream provider, for harnesses that route to several (OpenCode). */
  provider: Schema.optional(Schema.String),
  /** Reasoning effort levels this model accepts, when they differ per model (Codex). */
  efforts: Schema.optional(Schema.Array(Schema.String)),
  defaultEffort: Schema.optional(Schema.String)
})
export type HarnessModel = typeof HarnessModel.Type

export const HarnessCapabilities = Schema.Struct({
  planMode: Schema.Literals(["native", "read_only"]),
  acceptEdits: Schema.Literals(["native", "auto_approved"]),
  liveEffort: Schema.Boolean,
  allowForSession: Schema.Boolean,
  questions: Schema.Boolean,
  cost: Schema.Boolean,
  rateLimits: Schema.Boolean
})
export type HarnessCapabilities = typeof HarnessCapabilities.Type

export const HarnessDetection = Schema.Struct({
  id: HarnessId,
  installed: Schema.Boolean,
  authenticated: Schema.optional(Schema.Boolean),
  version: Schema.optional(Schema.String),
  binary: Schema.optional(Schema.String),
  detail: Schema.optional(Schema.String),
  models: Schema.optional(Schema.Array(HarnessModel)),
  efforts: Schema.optional(Schema.Array(Schema.String)),
  defaultModel: Schema.optional(Schema.String),
  capabilities: Schema.optional(HarnessCapabilities)
})
export type HarnessDetection = typeof HarnessDetection.Type

export const DaemonInfo = Schema.Struct({
  version: Schema.String,
  pid: Schema.Number,
  startedAt: Schema.String,
  dataDir: Schema.String,
  persistent: Schema.Boolean,
  activeStewardRuns: Schema.Number,
  observedSessions: Schema.Number
})
export type DaemonInfo = typeof DaemonInfo.Type

export const Diff = Schema.Struct({
  branch: NullableString,
  baseCommit: NullableString,
  headCommit: NullableString,
  files: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      status: Schema.String,
      additions: Schema.Number,
      deletions: Schema.Number
    })
  ),
  patch: Schema.String,
  commits: Schema.Array(Schema.Struct({ sha: Schema.String, subject: Schema.String }))
})
export type Diff = typeof Diff.Type

/** Daemon-owned launch defaults for Steward runs. */
export const HarnessDefaults = Schema.Struct({
  model: Schema.NullOr(Schema.String.check(Schema.isMaxLength(500))),
  permissionMode: PermissionMode,
  instructions: Schema.String.check(Schema.isMaxLength(20_000))
})
export type HarnessDefaults = typeof HarnessDefaults.Type

export const HarnessSettings = Schema.Struct({
  defaultHarness: HarnessId,
  harnesses: Schema.Struct({
    claude: HarnessDefaults,
    codex: HarnessDefaults,
    opencode: HarnessDefaults,
    antigravity: HarnessDefaults,
    mock: HarnessDefaults
  })
})
export type HarnessSettings = typeof HarnessSettings.Type
