import type { ChangeNotice, Project } from "@agentdesk/contracts"
import { CliError, type Client, Exit } from "./client"

export interface Output {
  readonly json: boolean
  readonly write: (line: string) => void
}

const ambiguous = (kind: string, query: string, matches: ReadonlyArray<string>) =>
  new CliError(`"${query}" matches ${matches.length} ${kind}s:\n  ${matches.join("\n  ")}`, Exit.target, { matches })

/**
 * Find one item by full id, then by an extra key (project key), then by a unique id prefix
 * of at least 4 characters. Ambiguity changes nothing and exits 3.
 */
export const resolveOne = <T extends { id: string }>(
  kind: string,
  query: string,
  items: ReadonlyArray<T>,
  key?: (item: T) => string | undefined
): T => {
  const exact = items.find((i) => i.id === query)
  if (exact) return exact
  const keyed = key ? items.filter((i) => key(i)?.toLowerCase() === query.toLowerCase()) : []
  if (keyed.length === 1) return keyed[0]!
  if (keyed.length > 1)
    throw ambiguous(
      kind,
      query,
      keyed.map((i) => i.id)
    )
  const prefixed = query.length >= 4 ? items.filter((i) => i.id.startsWith(query)) : []
  if (prefixed.length === 1) return prefixed[0]!
  if (prefixed.length > 1)
    throw ambiguous(
      kind,
      query,
      prefixed.map((i) => i.id)
    )
  throw new CliError(`No ${kind} matches "${query}"`, Exit.target)
}

const pad = (s: string, n: number) => (s.length >= n ? s.slice(0, n) : s + " ".repeat(n - s.length))

export const status = async (client: Client, out: Output) => {
  const info = await client.get<Record<string, unknown>>("/info")
  if (out.json) out.write(JSON.stringify(info))
  else for (const [k, v] of Object.entries(info)) out.write(`${pad(k, 18)} ${String(v)}`)
  return Exit.ok
}

export const projects = async (client: Client, out: Output) => {
  const list = await client.get<ReadonlyArray<Project>>("/projects")
  if (out.json) out.write(JSON.stringify(list))
  else for (const p of list) out.write(`${pad(p.id, 36)}  ${pad(p.key, 6)}  ${pad(p.name, 24)}  ${p.repoPath}`)
  return Exit.ok
}

export const events = async (client: Client, out: Output, signal: AbortSignal) => {
  try {
    for await (const msg of client.stream("/events", signal)) {
      if (msg.event === "ready" || !msg.data) continue
      const notice = JSON.parse(msg.data) as ChangeNotice
      out.write(JSON.stringify(notice))
    }
  } catch (e) {
    if (signal.aborted) return Exit.interrupted
    throw e
  }
  return Exit.ok
}

export const uiUrl = (conn: { readonly url: string; readonly token: string }) => {
  const url = new URL(conn.url)
  url.searchParams.set("token", conn.token)
  return url.toString()
}
