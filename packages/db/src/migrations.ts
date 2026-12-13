/**
 * Ordered, append-only SQL migrations. Embedded as strings so the daemon can be
 * bundled into a single file without shipping a migrations folder.
 * Never edit a released migration; add a new one.
 */
export interface Migration {
  readonly id: number
  readonly name: string
  readonly sql: string
  /**
   * Run with foreign key enforcement off, as SQLite's table-rebuild procedure requires
   * (a referenced table cannot be dropped and recreated otherwise). Integrity is checked
   * with `PRAGMA foreign_key_check` before the migration commits.
   */
  readonly foreignKeysOff?: boolean
}

export const migrations: ReadonlyArray<Migration> = [
  {
    id: 1,
    name: "initial",
    sql: /* sql */ `
CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  repo_path TEXT NOT NULL,
  default_branch TEXT NOT NULL,
  git_provider TEXT NOT NULL,
  default_harness TEXT NOT NULL,
  steward_harness TEXT,
  steward_model TEXT,
  beads_mode TEXT NOT NULL DEFAULT 'auto',
  test_command TEXT,
  setup_command TEXT,
  brief TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE workspaces (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  node_id TEXT,
  branch TEXT NOT NULL,
  path TEXT NOT NULL,
  base_commit TEXT NOT NULL,
  cleanup_state TEXT NOT NULL,
  setup_state TEXT NOT NULL DEFAULT 'done',
  locked_by TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX workspaces_project_idx ON workspaces(project_id);
CREATE INDEX workspaces_node_idx ON workspaces(node_id);

CREATE TABLE project_nodes (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  outcome_reason TEXT,
  workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL,
  branch TEXT,
  base_commit TEXT,
  head_commit TEXT,
  harness TEXT,
  external_ref TEXT,
  verified_at TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX nodes_project_idx ON project_nodes(project_id);
CREATE INDEX nodes_status_idx ON project_nodes(project_id, status);

CREATE TABLE node_edges (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  from_node_id TEXT NOT NULL REFERENCES project_nodes(id) ON DELETE CASCADE,
  to_node_id TEXT NOT NULL REFERENCES project_nodes(id) ON DELETE CASCADE,
  relation TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX edges_project_idx ON node_edges(project_id);
CREATE UNIQUE INDEX edges_unique_rel ON node_edges(from_node_id, to_node_id, relation);

CREATE TABLE research_items (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  node_id TEXT REFERENCES project_nodes(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  finding TEXT NOT NULL,
  citations TEXT NOT NULL DEFAULT '[]',
  source_harness TEXT,
  source_session_id TEXT,
  stale INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX research_project_idx ON research_items(project_id);
CREATE INDEX research_node_idx ON research_items(node_id);

CREATE VIRTUAL TABLE research_fts USING fts5(title, finding, content='research_items', content_rowid='rowid');
CREATE TRIGGER research_ai AFTER INSERT ON research_items BEGIN
  INSERT INTO research_fts(rowid, title, finding) VALUES (new.rowid, new.title, new.finding);
END;
CREATE TRIGGER research_ad AFTER DELETE ON research_items BEGIN
  INSERT INTO research_fts(research_fts, rowid, title, finding) VALUES ('delete', old.rowid, old.title, old.finding);
END;
CREATE TRIGGER research_au AFTER UPDATE OF title, finding ON research_items BEGIN
  INSERT INTO research_fts(research_fts, rowid, title, finding) VALUES ('delete', old.rowid, old.title, old.finding);
  INSERT INTO research_fts(rowid, title, finding) VALUES (new.rowid, new.title, new.finding);
END;

CREATE TABLE steward_runs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  node_id TEXT REFERENCES project_nodes(id) ON DELETE SET NULL,
  job TEXT NOT NULL,
  trigger TEXT NOT NULL,
  harness TEXT NOT NULL,
  model TEXT,
  status TEXT NOT NULL,
  input_summary TEXT NOT NULL DEFAULT '',
  mutations_count INTEGER NOT NULL DEFAULT 0,
  usage TEXT,
  error TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX steward_project_idx ON steward_runs(project_id, started_at);

CREATE TABLE project_intakes (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  raw_input TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  steward_run_id TEXT REFERENCES steward_runs(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  assembled_at TEXT
);
CREATE INDEX intakes_project_idx ON project_intakes(project_id, created_at);

CREATE TABLE pinned_sources (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  intake_id TEXT REFERENCES project_intakes(id) ON DELETE SET NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  ref TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  raw_snapshot TEXT NOT NULL DEFAULT '',
  snapshot_hash TEXT,
  last_synced_at TEXT,
  drift_detected INTEGER NOT NULL DEFAULT 0,
  drift_summary TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX sources_project_idx ON pinned_sources(project_id);
CREATE UNIQUE INDEX sources_project_ref ON pinned_sources(project_id, ref);

CREATE TABLE observed_sessions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  node_id TEXT REFERENCES project_nodes(id) ON DELETE SET NULL,
  harness TEXT NOT NULL,
  external_session_id TEXT NOT NULL,
  cwd TEXT NOT NULL,
  branch TEXT,
  transcript_path TEXT,
  state TEXT NOT NULL DEFAULT 'active',
  last_hook_event TEXT,
  last_digest_cursor INTEGER NOT NULL DEFAULT 0,
  summary TEXT NOT NULL DEFAULT '',
  started_at TEXT NOT NULL,
  last_activity_at TEXT NOT NULL
);
CREATE INDEX observed_project_idx ON observed_sessions(project_id);
CREATE UNIQUE INDEX observed_harness_ext_id ON observed_sessions(harness, external_session_id);

CREATE TABLE timeline_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  node_id TEXT REFERENCES project_nodes(id) ON DELETE SET NULL,
  kind TEXT NOT NULL,
  actor TEXT NOT NULL,
  harness TEXT,
  title TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  citations TEXT NOT NULL DEFAULT '[]',
  at TEXT NOT NULL
);
CREATE INDEX timeline_project_idx ON timeline_events(project_id, id);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`
  },
  { id: 2, name: "research_file_stamps", sql: "ALTER TABLE research_items ADD COLUMN file_stamps TEXT;" },
  { id: 3, name: "steward_test_status", sql: "ALTER TABLE steward_runs ADD COLUMN test_status TEXT;" },
  {
    id: 4,
    name: "itemized_memory",
    sql: /* sql */ `
CREATE TABLE brief_items (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  helpful INTEGER NOT NULL DEFAULT 0,
  harmful INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  removed_at TEXT,
  removed_reason TEXT
);
CREATE INDEX brief_items_project_idx ON brief_items(project_id, removed_at, sort_order);
INSERT INTO brief_items (id, project_id, text, created_at, updated_at)
SELECT lower(substr(h, 1, 8) || '-' || substr(h, 9, 4) || '-' || substr(h, 13, 4) || '-' || substr(h, 17, 4) || '-' || substr(h, 21)),
  id, brief, updated_at, updated_at
FROM (SELECT hex(randomblob(16)) AS h, id, brief, updated_at FROM projects WHERE trim(brief) != '');

ALTER TABLE research_items ADD COLUMN valid_from TEXT;
UPDATE research_items SET valid_from = created_at;
ALTER TABLE research_items ADD COLUMN invalidated_at TEXT;
ALTER TABLE research_items ADD COLUMN superseded_by TEXT;
ALTER TABLE research_items ADD COLUMN invalidation_reason TEXT;
ALTER TABLE research_items ADD COLUMN verified_at TEXT;
ALTER TABLE research_items ADD COLUMN citation_hashes TEXT;
ALTER TABLE research_items DROP COLUMN file_stamps;
CREATE INDEX research_current_idx ON research_items(project_id, invalidated_at);
CREATE INDEX research_superseded_idx ON research_items(superseded_by);

ALTER TABLE timeline_events ADD COLUMN summary_id INTEGER;
`
  },
  {
    id: 5,
    name: "variant_comparisons",
    sql: /* sql */ `
CREATE TABLE comparisons (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  node_ids TEXT NOT NULL,
  facts TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  criteria TEXT NOT NULL DEFAULT '[]',
  recommendation TEXT,
  steward_run_id TEXT REFERENCES steward_runs(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX comparisons_project_idx ON comparisons(project_id, created_at);
`
  },
  {
    id: 6,
    name: "drop_beads",
    sql: /* sql */ `
ALTER TABLE projects DROP COLUMN beads_mode;
DELETE FROM timeline_events WHERE kind = 'tasks_synced';
UPDATE project_nodes SET external_ref = NULL WHERE external_ref LIKE 'beads:%';
`
  }
]
