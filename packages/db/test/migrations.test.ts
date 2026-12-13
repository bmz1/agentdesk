import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { eq } from "drizzle-orm"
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
})
