import { open } from "node:fs/promises"
import { isRecord, redactSecrets } from "@agentdesk/harness-core"
import type { observedSessions } from "@agentdesk/db"

export type Session = typeof observedSessions.$inferSelect
export type Delta = { session: Session; cursor: number; text: string }

// Claude message blocks, Codex response_item records, and OpenCode's local event journal.
// Drop reasoning, tool output and embedded media before constructing the model input.
function extract(raw: unknown) {
  if (!isRecord(raw)) return
  const msg = isRecord(raw.message) ? raw.message : isRecord(raw.payload) ? raw.payload : raw
  if (raw.type === "event_msg" || raw.type === "session_meta") return
  const assistant = msg.role === "assistant" || msg.type === "assistant" || msg.type === "PLANNER_RESPONSE"
  const blocks = Array.isArray(msg.content) ? msg.content : Array.isArray(msg.parts) ? msg.parts : [msg]
  const parts: string[] = []
  let activity = assistant && [msg.toolCalls, msg.tool_calls].some((c) => Array.isArray(c) && c.length > 0)
  for (const block of blocks) {
    if (!isRecord(block)) continue
    if (
      ["tool", "tool_use", "function_call", "custom_tool_call", "file", "file_change", "session.tool.called"].includes(String(block.type))
    ) {
      activity = true
      parts.push(
        "tool " +
          String(block.name ?? block.tool ?? block.type) +
          " " +
          JSON.stringify(block.input ?? block.arguments ?? block.path ?? "").slice(0, 500)
      )
    } else if (assistant) {
      const text = block.text ?? block.content
      if (typeof text === "string") parts.push(text.slice(0, 2000))
    }
  }
  if (activity && !parts.length) parts.push("tool activity")
  if (parts.length) return { assistant, activity, text: parts.join(" "), id: msg.id }
}

export async function readDelta(session: Session): Promise<Delta | undefined> {
  if (!session.transcriptPath || !session.transcriptPath.endsWith(".jsonl")) return
  const file = await open(session.transcriptPath, "r")
  try {
    const { size } = await file.stat()
    let cursor = size < session.lastDigestCursor ? 0 : session.lastDigestCursor
    if (size === cursor) return
    const turns = new Set<unknown>()
    let activity = false,
      text = ""
    // Snapshot EOF. Never consume a half-written record or advance past omitted turns.
    const stream = file.createReadStream({ start: cursor, end: size - 1, autoClose: false })
    let pending = Buffer.alloc(0)
    for await (const chunk of stream) {
      pending = Buffer.concat([pending, chunk])
      let i = 0
      while (i < pending.length) {
        const end = pending.indexOf(10, i)
        if (end < 0) break
        const line = pending.toString("utf8", i, end)
        cursor += end + 1 - i
        i = end + 1
        let raw: unknown
        try {
          raw = JSON.parse(line)
        } catch {
          continue
        }
        const part = extract(raw)
        if (!part) continue
        if (part.assistant) turns.add(part.id ?? cursor)
        activity ||= part.activity
        text += part.text.slice(0, 2400) + "\n"
        if (text.length >= 16000 && (activity || turns.size >= 2)) return { session, cursor, text: redactSecrets(text) }
      }
      pending = pending.subarray(i)
    }
    if (activity || turns.size >= 2) return { session, cursor, text: redactSecrets(text) }
  } finally {
    await file.close()
  }
}
