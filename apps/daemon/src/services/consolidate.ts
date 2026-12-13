import { shortRef, type StewardPatch } from "@agentdesk/contracts"
import { type Db, researchItems, timelineEvents } from "@agentdesk/db"
import { and, asc, desc, eq, inArray, isNull, lte } from "drizzle-orm"
import { BadRequest } from "../errors"
import { applyBriefOps, currentBrief, isHarmful } from "./brief"
import { append } from "./timeline"

export const consolidateInstructions = `Consolidate project memory. Work only from the evidence and read-only repository inspection.
- duplicates lists groups of findings that look alike. Merge true duplicates with one upsertResearch whose supersedes lists every merged id. Leave distinct findings alone.
- stale lists findings whose cited lines changed. Read the cited code. If the finding still holds, put its id in confirmResearch. If it changed, return an upsertResearch with corrected citations that supersedes it. If it no longer holds, retireResearch it with a reason.
- oldTimeline lists old events. Return summarizeTimeline entries that collapse contiguous runs (fromId..toId) into one event with a short factual title and detail. Keep decisions, dead ends and landed work visible in the detail.
- brief lists the Living Brief items. Use briefOps to merge overlapping items or remove obsolete ones. Never rewrite the whole brief.
Do not return upsertNodes, addEdges or timeline.`

/** Recent events stay as they are; only older ones are offered for summarizing. */
const KEEP_RECENT_EVENTS = 40
const MAX_OLD_EVENTS = 200

const words = (text: string) => new Set(text.toLowerCase().match(/[a-z0-9_]{3,}/g) ?? [])
const jaccard = (a: Set<string>, b: Set<string>) => {
  let shared = 0
  for (const w of a) if (b.has(w)) shared++
  return shared / (a.size + b.size - shared || 1)
}

/**
 * Cheap, deterministic near-duplicate candidates (word overlap of title and finding). The model
 * decides which groups really are the same finding, so this only needs good recall.
 */
export function duplicateGroups(rows: ReadonlyArray<{ id: string; title: string; finding: string }>, threshold = 0.5) {
  const sets = rows.map((r) => words(r.title + " " + r.finding))
  const parent = rows.map((_, i) => i)
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)))
  for (let i = 0; i < rows.length; i++)
    for (let j = i + 1; j < rows.length; j++) if (jaccard(sets[i]!, sets[j]!) >= threshold) parent[find(j)] = find(i)
  const groups = new Map<number, string[]>()
  rows.forEach((r, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), r.id]))
  return [...groups.values()].filter((g) => g.length > 1)
}

function oldEvents(db: Db, projectId: string) {
  const recent = db
    .select({ id: timelineEvents.id })
    .from(timelineEvents)
    .where(eq(timelineEvents.projectId, projectId))
    .orderBy(desc(timelineEvents.id))
    .limit(1)
    .offset(KEEP_RECENT_EVENTS)
    .get()
  if (!recent) return []
  return db
    .select()
    .from(timelineEvents)
    .where(and(eq(timelineEvents.projectId, projectId), isNull(timelineEvents.summaryId), lte(timelineEvents.id, recent.id)))
    .orderBy(asc(timelineEvents.id))
    .limit(MAX_OLD_EVENTS)
    .all()
}

export function consolidationEvidence(db: Db, projectId: string) {
  const research = db
    .select()
    .from(researchItems)
    .where(and(eq(researchItems.projectId, projectId), isNull(researchItems.invalidatedAt)))
    .all()
  const ref = (id: string) => shortRef("r", id)
  return {
    research: research.map((r) => ({ id: ref(r.id), title: r.title, finding: r.finding, citations: r.citations, stale: r.stale })),
    duplicates: duplicateGroups(research).map((g) => g.map(ref)),
    stale: research.filter((r) => r.stale).map((r) => ref(r.id)),
    oldTimeline: oldEvents(db, projectId).map((e) => ({
      id: e.id,
      at: e.at,
      kind: e.kind,
      title: e.title,
      detail: e.detail.slice(0, 200)
    })),
    brief: currentBrief(db, projectId).map((b) => ({ id: shortRef("b", b.id), text: b.text, helpful: b.helpful, harmful: b.harmful }))
  }
}

/** Drop brief items that digests reported as misleading more often than helpful. */
export function pruneHarmfulBrief(db: Db, projectId: string, at: string) {
  const ops = currentBrief(db, projectId)
    .filter(isHarmful)
    .map((b) => ({ op: "remove" as const, id: b.id, reason: "Reported harmful " + b.harmful + "×, helpful " + b.helpful + "×" }))
  return ops.length ? applyBriefOps(db, projectId, ops, "steward", at) : 0
}

/** Collapse old events into summary events. Ranges must lie within the offered old events. */
export function summarizeTimeline(db: Db, projectId: string, entries: NonNullable<StewardPatch["summarizeTimeline"]>) {
  let count = 0
  const offered = new Map(oldEvents(db, projectId).map((e) => [e.id, e]))
  for (const s of entries) {
    if (s.toId < s.fromId) throw new BadRequest({ message: "Invalid timeline range" })
    const range = db
      .select()
      .from(timelineEvents)
      .where(and(eq(timelineEvents.projectId, projectId), isNull(timelineEvents.summaryId)))
      .all()
      .filter((e) => e.id >= s.fromId && e.id <= s.toId)
    if (range.length < 2 || range.some((e) => !offered.has(e.id))) throw new BadRequest({ message: "Timeline range is not summarizable" })
    const summary = append(db, projectId, {
      actor: "steward",
      kind: "timeline_summarized",
      title: s.title,
      detail: s.detail + "\n(" + range.length + " events, #" + s.fromId + "–#" + s.toId + ")"
    })
    // Keep the summary where its events were: it takes the time of the last summarized event.
    db.update(timelineEvents)
      .set({ at: range.at(-1)!.at })
      .where(eq(timelineEvents.id, summary.id))
      .run()
    db.update(timelineEvents)
      .set({ summaryId: summary.id })
      .where(
        inArray(
          timelineEvents.id,
          range.map((e) => e.id)
        )
      )
      .run()
    count++
  }
  return count
}
