import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { eq } from "drizzle-orm"
import BetterSqlite3 from "better-sqlite3"
import { afterEach, describe, expect, it } from "vitest"
import { migrate, migrations, openDatabase, projectNodes, projects, researchItems } from "../src"

describe("db migrations", () => {
  const dirs: Array<string> = []
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  it("applies the initial schema idempotently and enables WAL + foreign keys", () => {
    const dir = mkdtempSync(join(tmpdir(), "agentdesk-db-"))
    dirs.push(dir)
    const file = join(dir, "test.db")
    const opened = openDatabase(file)
    expect(opened.sqlite.pragma("journal_mode", { simple: true })).toBe("wal")
    expect(opened.sqlite.pragma("foreign_keys", { simple: true })).toBe(1)
    expect(migrate(opened.sqlite, migrations)).toEqual([])
    expect(opened.sqlite.prepare("PRAGMA foreign_key_check").all()).toEqual([])
    opened.close()
  })

  it("keeps research_fts in sync on insert, update, and delete and cascades project removal", () => {
    const dir = mkdtempSync(join(tmpdir(), "agentdesk-db-"))
    dirs.push(dir)
    const opened = openDatabase(join(dir, "test.db"))
    const now = "2026-12-12T00:00:00.000Z"

    opened.db
      .insert(projects)
      .values({
        id: "p1",
        key: "DEMO",
        name: "Demo",
        repoPath: "/tmp/demo",
        defaultBranch: "main",
        gitProvider: "github",
        defaultHarness: "claude",
        brief: "Migrate retry logic",
        status: "active",
        createdAt: now,
        updatedAt: now
      })
      .run()

    opened.db
      .insert(projectNodes)
      .values({
        id: "n1",
        projectId: "p1",
        kind: "goal",
        status: "active",
        title: "Retry migration",
        summary: "",
        sortOrder: 0,
        createdAt: now,
        updatedAt: now
      })
      .run()

    opened.db
      .insert(researchItems)
      .values({
        id: "r1",
        projectId: "p1",
        nodeId: "n1",
        title: "Billing 429 retry loop",
        finding: "Uses exponential backoff in src/billing/retry.ts:44",
        citations: [{ kind: "file", ref: "src/billing/retry.ts:44" }],
        sourceHarness: "claude",
        stale: false,
        createdAt: now,
        updatedAt: now
      })
      .run()

    const search = (q: string) =>
      opened.sqlite
        .prepare("SELECT r.id FROM research_fts f JOIN research_items r ON r.rowid = f.rowid WHERE research_fts MATCH ?")
        .all(q) as Array<{ id: string }>

    expect(search("exponential")).toEqual([{ id: "r1" }])

    opened.db
      .update(researchItems)
      .set({ finding: "Uses jittered backoff with 60s grace window", updatedAt: now })
      .where(eq(researchItems.id, "r1"))
      .run()
    expect(search("exponential")).toEqual([])
    expect(search("jittered")).toEqual([{ id: "r1" }])

    opened.db.delete(projects).where(eq(projects.id, "p1")).run()
    expect(opened.db.select().from(projectNodes).all()).toEqual([])
    expect(opened.db.select().from(researchItems).all()).toEqual([])
    expect(search("jittered")).toEqual([])
    opened.close()
  })

  it("itemizes existing briefs and starts research validity at capture time", () => {
    const dir = mkdtempSync(join(tmpdir(), "agentdesk-db-"))
    dirs.push(dir)
    const sqlite = new BetterSqlite3(join(dir, "test.db"))
    migrate(
      sqlite,
      migrations.filter((m) => m.id < 4)
    )
    const now = "2026-12-01T00:00:00.000Z"
    const project = sqlite.prepare(
      "INSERT INTO projects (id, key, name, repo_path, default_branch, git_provider, default_harness, brief, created_at, updated_at) VALUES (?, ?, 'P', '/r', 'main', 'none', 'mock', ?, ?, ?)"
    )
    project.run("p1", "P1", "Ship it", now, now)
    project.run("p2", "P2", "", now, now)
    sqlite
      .prepare(
        "INSERT INTO research_items (id, project_id, title, finding, citations, file_stamps, created_at, updated_at) VALUES ('r1', 'p1', 't', 'f', '[]', '[]', ?, ?)"
      )
      .run(now, now)
    expect(
      migrate(
        sqlite,
        migrations.filter((m) => m.id <= 4)
      )
    ).toEqual([4])
    const items = sqlite.prepare("SELECT id, project_id, text FROM brief_items").all() as Array<{
      id: string
      project_id: string
      text: string
    }>
    expect(items).toEqual([
      { id: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/), project_id: "p1", text: "Ship it" }
    ])
    expect(sqlite.prepare("SELECT valid_from, invalidated_at FROM research_items").get()).toEqual({ valid_from: now, invalidated_at: null })

    // Migration 6 removes the Beads integration's column, events and node refs, and keeps the nodes.
    const node = sqlite.prepare(
      "INSERT INTO project_nodes (id, project_id, kind, title, status, external_ref, created_at, updated_at) VALUES (?, 'p1', 'task', ?, 'open', ?, ?, ?)"
    )
    node.run("n1", "Mirrored", "beads:bd-1", now, now)
    node.run("n2", "Linked", "jira:PAY-1", now, now)
    sqlite
      .prepare(
        "INSERT INTO timeline_events (id, project_id, kind, actor, title, at) VALUES (1, 'p1', 'tasks_synced', 'steward', 'Synced', ?), (2, 'p1', 'task_updated', 'user', 'Kept', ?)"
      )
      .run(now, now)
    expect(migrate(sqlite, migrations)).toEqual([5, 6])
    const columns = (sqlite.prepare("PRAGMA table_info(projects)").all() as Array<{ name: string }>).map((c) => c.name)
    expect(columns).not.toContain("beads_mode")
    expect(sqlite.prepare("SELECT id, external_ref FROM project_nodes ORDER BY id").all()).toEqual([
      { id: "n1", external_ref: null },
      { id: "n2", external_ref: "jira:PAY-1" }
    ])
    expect(sqlite.prepare("SELECT id FROM timeline_events").all()).toEqual([{ id: 2 }])
    sqlite.close()
  })
})
