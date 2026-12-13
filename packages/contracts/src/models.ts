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
  excerpt: Schema.optional(Schema.String),
  /** Optional code symbol at the cited location (for example `parseConfig`), as a code indexer would name it. */
  symbol: Schema.optional(Schema.String)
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
  /** Short reference (`r:1a2b3c`) shown in context.md and accepted by `agentdesk show`. */
  ref: Schema.String,
  /** True while a cited file region differs from when the finding was recorded or last verified. */
  stale: Schema.Boolean,
  /** When the project started believing this finding. */
  validFrom: Schema.String,
  /** When the project stopped believing it. Null while it is current. */
  invalidatedAt: NullableString,
  /** The finding that replaced this one, if any. */
  supersededBy: NullableString,
  invalidationReason: NullableString,
  /** Last time a Steward re-checked the finding against the cited code. */
  verifiedAt: NullableString,
  createdAt: Schema.String,
  updatedAt: Schema.String
})
export type ResearchItem = typeof ResearchItem.Type

/** One entry of the itemized Living Brief. The Steward edits single items instead of rewriting the brief. */
export const BriefItem = Schema.Struct({
  id: Schema.String,
  ref: Schema.String,
  projectId: Schema.String,
  text: Schema.String,
  sortOrder: Schema.Number,
  /** How often a digest reported that the item helped or misled an agent. */
  helpful: Schema.Number,
  harmful: Schema.Number,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  removedAt: NullableString,
  removedReason: NullableString
})
export type BriefItem = typeof BriefItem.Type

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
  /** Set when consolidation collapsed this event into the summary event with this id. */
  summaryId: Schema.NullOr(Schema.Number),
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
export const BriefOp = Schema.Union([
  Schema.Struct({ op: Schema.Literal("add"), text: Schema.NonEmptyString }),
  Schema.Struct({ op: Schema.Literal("update"), id: Schema.NonEmptyString, text: Schema.NonEmptyString }),
  Schema.Struct({ op: Schema.Literal("remove"), id: Schema.NonEmptyString, reason: Schema.NonEmptyString }),
  /** ACE-style feedback: the item helped or misled the agent in the digested session. */
  Schema.Struct({ op: Schema.Literal("mark"), id: Schema.NonEmptyString, verdict: Schema.Literals(["helpful", "harmful"]) })
])
export type BriefOp = typeof BriefOp.Type

export const StewardPatch = Schema.Struct({
  /** Itemized edits to the Living Brief. Items are addressed by id or short ref (`b:1a2b3c`). */
  briefOps: Schema.optional(Schema.Array(BriefOp)),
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
        citations: Schema.NonEmptyArray(Citation),
        /** Current findings this one replaces. They stay in history with an end date. */
        supersedes: Schema.optional(Schema.Array(Schema.NonEmptyString))
      })
    )
  ),
  /** Findings that no longer hold and have no replacement. */
  retireResearch: Schema.optional(Schema.Array(Schema.Struct({ id: Schema.NonEmptyString, reason: Schema.NonEmptyString }))),
  /** Stale findings re-checked against the current code and still true. */
  confirmResearch: Schema.optional(Schema.Array(Schema.NonEmptyString)),
  /** Collapse a contiguous range of old timeline events into one summary event (consolidate only). */
  summarizeTimeline: Schema.optional(
    Schema.Array(Schema.Struct({ fromId: Schema.Number, toId: Schema.Number, title: Schema.NonEmptyString, detail: Schema.String }))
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
  /** compare only: a trade-off matrix over the compared variants. */
  comparison: Schema.optional(
    Schema.Struct({
      summary: Schema.NonEmptyString,
      criteria: Schema.Array(
        Schema.Struct({
          name: Schema.NonEmptyString,
          cells: Schema.Array(Schema.Struct({ nodeId: Schema.NonEmptyString, assessment: Schema.String }))
        })
      ),
      recommendation: Schema.optional(NullableString)
    })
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

export const VariantFacts = Schema.Struct({
  nodeId: Schema.String,
  title: Schema.String,
  status: Schema.String,
  branch: NullableString,
  files: Schema.Array(Schema.String),
  additions: Schema.Number,
  deletions: Schema.Number,
  /** Files this variant changes that another compared variant also changes. */
  overlap: Schema.Array(Schema.String),
  testStatus: NullableString
})
export type VariantFacts = typeof VariantFacts.Type

export const Comparison = Schema.Struct({
  id: Schema.String,
  projectId: Schema.String,
  nodeIds: Schema.Array(Schema.String),
  facts: Schema.Array(VariantFacts),
  summary: Schema.String,
  criteria: Schema.Array(
    Schema.Struct({ name: Schema.String, cells: Schema.Array(Schema.Struct({ nodeId: Schema.String, assessment: Schema.String })) })
  ),
  recommendation: NullableString,
  stewardRunId: NullableString,
  createdAt: Schema.String
})
export type Comparison = typeof Comparison.Type

/** What `agentdesk launch` runs: the native harness in the node's worktree with attribution variables. */
export const LaunchPlan = Schema.Struct({
  nodeId: Schema.String,
  workspaceId: Schema.String,
  cwd: Schema.String,
  harness: HarnessId,
  command: Schema.Array(Schema.String),
  env: Schema.Record(Schema.String, Schema.String),
  /** Setup output when the worktree's setup script ran for this launch. */
  setup: Schema.optional(Schema.Struct({ ok: Schema.Boolean, output: Schema.String }))
})
export type LaunchPlan = typeof LaunchPlan.Type

/** Whether the optional Beads task tracker is wired to a project, and why not when it is off. */
export const BeadsStatus = Schema.Struct({
  mode: BeadsMode,
  available: Schema.Boolean,
  binary: NullableString,
  reason: NullableString
})
export type BeadsStatus = typeof BeadsStatus.Type

/** Counts from one Beads exchange: what AgentDesk pushed to Beads and what it pulled back. */
export const BeadsSyncResult = Schema.Struct({
  status: BeadsStatus,
  created: Schema.Number,
  updated: Schema.Number,
  removed: Schema.Number,
  edges: Schema.Number,
  pushed: Schema.Number
})
export type BeadsSyncResult = typeof BeadsSyncResult.Type

/** `GET /projects/:id/memory/:ref`: one memory item with its citations, history and related events. */
export const MemoryRecord = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("research"),
    item: ResearchItem,
    /** Every version of the finding, oldest first, including `item`. */
    history: Schema.Array(ResearchItem),
    timeline: Schema.Array(TimelineEvent)
  }),
  Schema.Struct({ kind: Schema.Literal("brief"), item: BriefItem, timeline: Schema.Array(TimelineEvent) }),
  Schema.Struct({
    kind: Schema.Literal("node"),
    item: ProjectNode,
    edges: Schema.Array(NodeEdge),
    research: Schema.Array(ResearchItem),
    timeline: Schema.Array(TimelineEvent)
  })
])
export type MemoryRecord = typeof MemoryRecord.Type
