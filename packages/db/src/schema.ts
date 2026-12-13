import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core"

export interface StoredCitation {
  readonly kind: "file" | "commit" | "url" | "session" | "source" | "memory"
  readonly ref: string
  readonly excerpt?: string
  readonly symbol?: string
}

/** Hash of a cited file region: the whole file when `lines` is 0. `missing` records a deleted file. */
export interface StoredCitationHash {
  readonly hash: string
  readonly lines: number
}

export interface StoredStewardUsage {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly costUsd: number | null
}

const ts = (name: string) => text(name)
const json = <T>(name: string) => text(name, { mode: "json" }).$type<T>()

export const projects = sqliteTable("projects", {
  id: text("id").primaryKey(),
  key: text("key").notNull().unique(),
  name: text("name").notNull(),
  repoPath: text("repo_path").notNull(),
  defaultBranch: text("default_branch").notNull(),
  gitProvider: text("git_provider").notNull(),
  defaultHarness: text("default_harness").notNull(),
  stewardHarness: text("steward_harness"),
  stewardModel: text("steward_model"),
  beadsMode: text("beads_mode").notNull().default("auto"),
  testCommand: text("test_command"),
  setupCommand: text("setup_command"),
  /** Living project goal assembled from intakes and ongoing work. */
  brief: text("brief").notNull().default(""),
  status: text("status").notNull().default("active"),
  createdAt: ts("created_at").notNull(),
  updatedAt: ts("updated_at").notNull()
})

export const workspaces = sqliteTable(
  "workspaces",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    nodeId: text("node_id"),
    branch: text("branch").notNull(),
    path: text("path").notNull(),
    baseCommit: text("base_commit").notNull(),
    cleanupState: text("cleanup_state").notNull(),
    setupState: text("setup_state").notNull().default("done"),
    lockedBy: text("locked_by"),
    createdAt: ts("created_at").notNull()
  },
  (t) => [index("workspaces_project_idx").on(t.projectId), index("workspaces_node_idx").on(t.nodeId)]
)

export const projectNodes = sqliteTable(
  "project_nodes",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    status: text("status").notNull().default("open"),
    title: text("title").notNull(),
    summary: text("summary").notNull().default(""),
    outcomeReason: text("outcome_reason"),
    workspaceId: text("workspace_id").references(() => workspaces.id, { onDelete: "set null" }),
    branch: text("branch"),
    baseCommit: text("base_commit"),
    headCommit: text("head_commit"),
    harness: text("harness"),
    externalRef: text("external_ref"),
    verifiedAt: ts("verified_at"),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: ts("created_at").notNull(),
    updatedAt: ts("updated_at").notNull()
  },
  (t) => [index("nodes_project_idx").on(t.projectId), index("nodes_status_idx").on(t.projectId, t.status)]
)

export const nodeEdges = sqliteTable(
  "node_edges",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    fromNodeId: text("from_node_id")
      .notNull()
      .references(() => projectNodes.id, { onDelete: "cascade" }),
    toNodeId: text("to_node_id")
      .notNull()
      .references(() => projectNodes.id, { onDelete: "cascade" }),
    relation: text("relation").notNull(),
    createdAt: ts("created_at").notNull()
  },
  (t) => [index("edges_project_idx").on(t.projectId), uniqueIndex("edges_unique_rel").on(t.fromNodeId, t.toNodeId, t.relation)]
)

export const researchItems = sqliteTable(
  "research_items",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    nodeId: text("node_id").references(() => projectNodes.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    finding: text("finding").notNull(),
    citations: json<Array<StoredCitation>>("citations").notNull(),
    sourceHarness: text("source_harness"),
    sourceSessionId: text("source_session_id"),
    /** JSON array, one entry per citation: the content hash of the cited lines, or null when not hashable. */
    citationHashes: json<Array<StoredCitationHash | null>>("citation_hashes"),
    validFrom: ts("valid_from"),
    invalidatedAt: ts("invalidated_at"),
    supersededBy: text("superseded_by"),
    invalidationReason: text("invalidation_reason"),
    verifiedAt: ts("verified_at"),
    stale: integer("stale", { mode: "boolean" }).notNull().default(false),
    createdAt: ts("created_at").notNull(),
    updatedAt: ts("updated_at").notNull()
  },
  (t) => [index("research_project_idx").on(t.projectId), index("research_node_idx").on(t.nodeId)]
)

export const stewardRuns = sqliteTable(
  "steward_runs",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    nodeId: text("node_id").references(() => projectNodes.id, { onDelete: "set null" }),
    job: text("job").notNull(),
    trigger: text("trigger").notNull(),
    harness: text("harness").notNull(),
    model: text("model"),
    status: text("status").notNull(),
    testStatus: text("test_status"),
    inputSummary: text("input_summary").notNull().default(""),
    mutationsCount: integer("mutations_count").notNull().default(0),
    usage: json<StoredStewardUsage | null>("usage"),
    error: text("error"),
    startedAt: ts("started_at").notNull(),
    finishedAt: ts("finished_at")
  },
  (t) => [index("steward_project_idx").on(t.projectId, t.startedAt)]
)

export const projectIntakes = sqliteTable(
  "project_intakes",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    rawInput: text("raw_input").notNull(),
    status: text("status").notNull().default("pending"),
    stewardRunId: text("steward_run_id").references(() => stewardRuns.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull(),
    assembledAt: ts("assembled_at")
  },
  (t) => [index("intakes_project_idx").on(t.projectId, t.createdAt)]
)

export const pinnedSources = sqliteTable(
  "pinned_sources",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    intakeId: text("intake_id").references(() => projectIntakes.id, { onDelete: "set null" }),
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    ref: text("ref").notNull(),
    summary: text("summary").notNull().default(""),
    rawSnapshot: text("raw_snapshot").notNull().default(""),
    snapshotHash: text("snapshot_hash"),
    lastSyncedAt: ts("last_synced_at"),
    driftDetected: integer("drift_detected", { mode: "boolean" }).notNull().default(false),
    driftSummary: text("drift_summary"),
    createdAt: ts("created_at").notNull(),
    updatedAt: ts("updated_at").notNull()
  },
  (t) => [index("sources_project_idx").on(t.projectId), uniqueIndex("sources_project_ref").on(t.projectId, t.ref)]
)

export const observedSessions = sqliteTable(
  "observed_sessions",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    nodeId: text("node_id").references(() => projectNodes.id, { onDelete: "set null" }),
    harness: text("harness").notNull(),
    externalSessionId: text("external_session_id").notNull(),
    cwd: text("cwd").notNull(),
    branch: text("branch"),
    transcriptPath: text("transcript_path"),
    state: text("state").notNull().default("active"),
    lastHookEvent: text("last_hook_event"),
    lastDigestCursor: integer("last_digest_cursor").notNull().default(0),
    summary: text("summary").notNull().default(""),
    startedAt: ts("started_at").notNull(),
    lastActivityAt: ts("last_activity_at").notNull()
  },
  (t) => [index("observed_project_idx").on(t.projectId), uniqueIndex("observed_harness_ext_id").on(t.harness, t.externalSessionId)]
)

export const timelineEvents = sqliteTable(
  "timeline_events",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    nodeId: text("node_id").references(() => projectNodes.id, { onDelete: "set null" }),
    kind: text("kind").notNull(),
    actor: text("actor").notNull(),
    harness: text("harness"),
    title: text("title").notNull(),
    detail: text("detail").notNull().default(""),
    citations: json<Array<StoredCitation>>("citations").notNull(),
    /** Set when consolidation collapsed this event into the summary event with this id. */
    summaryId: integer("summary_id"),
    at: ts("at").notNull()
  },
  (t) => [index("timeline_project_idx").on(t.projectId, t.id)]
)

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: json<unknown>("value").notNull()
})

export const briefItems = sqliteTable(
  "brief_items",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    text: text("text").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    helpful: integer("helpful").notNull().default(0),
    harmful: integer("harmful").notNull().default(0),
    createdAt: ts("created_at").notNull(),
    updatedAt: ts("updated_at").notNull(),
    removedAt: ts("removed_at"),
    removedReason: text("removed_reason")
  },
  (t) => [index("brief_items_project_idx").on(t.projectId, t.removedAt, t.sortOrder)]
)

/** Deterministic per-variant facts gathered before a compare run. */
export interface StoredVariantFacts {
  readonly nodeId: string
  readonly title: string
  readonly status: string
  readonly branch: string | null
  readonly files: ReadonlyArray<string>
  readonly additions: number
  readonly deletions: number
  readonly overlap: ReadonlyArray<string>
  readonly testStatus: string | null
}
export interface StoredCriterion {
  readonly name: string
  readonly cells: ReadonlyArray<{ readonly nodeId: string; readonly assessment: string }>
}

export const comparisons = sqliteTable(
  "comparisons",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    nodeIds: json<Array<string>>("node_ids").notNull(),
    facts: json<Array<StoredVariantFacts>>("facts").notNull(),
    summary: text("summary").notNull().default(""),
    criteria: json<Array<StoredCriterion>>("criteria").notNull(),
    recommendation: text("recommendation"),
    stewardRunId: text("steward_run_id").references(() => stewardRuns.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull()
  },
  (t) => [index("comparisons_project_idx").on(t.projectId, t.createdAt)]
)
