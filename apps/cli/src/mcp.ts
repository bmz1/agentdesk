import { createInterface } from "node:readline"
import { Effect, Stream } from "effect"
import pkg from "../package.json" with { type: "json" }
import type { CliFailure } from "./errors"

/**
 * A minimal stdio MCP server exposing AgentDesk recall in stages, so harnesses without shell
 * access can use it: search, then timeline, then open one item by reference.
 */
export const TOOLS = [
  {
    name: "agentdesk_search",
    description:
      "Search the project's cited research findings (full-text). Returns short refs (r:…) to open with agentdesk_get. Set history to include superseded and retired findings.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" }, history: { type: "boolean" } },
      additionalProperties: false
    }
  },
  {
    name: "agentdesk_timeline",
    description: "List recent project events (sessions digested, findings captured or superseded, brief edits, commits). Newest first.",
    inputSchema: {
      type: "object",
      properties: { limit: { type: "integer", minimum: 1, maximum: 500 }, all: { type: "boolean" } },
      additionalProperties: false
    }
  },
  {
    name: "agentdesk_get",
    description:
      "Open one memory item by short ref: r:… (finding, with citations and every earlier version), b:… (brief item) or n:… (task, decision or dead end).",
    inputSchema: { type: "object", properties: { ref: { type: "string" } }, required: ["ref"], additionalProperties: false }
  },
  {
    name: "agentdesk_brief",
    description: "The compiled project context for this working tree (same as .agentdesk/context.md).",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }
  }
] as const

interface Request {
  readonly jsonrpc: "2.0"
  readonly id?: string | number | null
  readonly method: string
  readonly params?: Record<string, unknown>
}

export interface McpBackend {
  /** GET a path under the current project (`/research?q=…`), or the compiled context when path is `/context`. */
  readonly get: (path: string) => Effect.Effect<unknown, CliFailure>
}

const toolPath = (name: string, args: Record<string, unknown>) => {
  switch (name) {
    case "agentdesk_search":
      return "/research?q=" + encodeURIComponent(String(args.query ?? "")) + (args.history ? "&history=1" : "")
    case "agentdesk_timeline":
      return "/timeline?limit=" + Number(args.limit ?? 20) + (args.all ? "&all=1" : "")
    case "agentdesk_get":
      return "/memory/" + encodeURIComponent(String(args.ref ?? ""))
    case "agentdesk_brief":
      return "/context"
  }
  return undefined
}

/** Handle one JSON-RPC message. Notifications get no response. */
export const handleMcp = (req: Request, backend: McpBackend): Effect.Effect<object | undefined> => {
  const reply = (result: unknown) => ({ jsonrpc: "2.0", id: req.id ?? null, result })
  const error = (code: number, message: string) => ({ jsonrpc: "2.0", id: req.id ?? null, error: { code, message } })
  if (req.id === undefined) return Effect.succeed(undefined)
  switch (req.method) {
    case "initialize":
      return Effect.succeed(
        reply({
          protocolVersion: typeof req.params?.protocolVersion === "string" ? req.params.protocolVersion : "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "agentdesk", version: pkg.version },
          instructions:
            "AgentDesk project memory. Search findings first, check the timeline for recent changes, then open single items by ref."
        })
      )
    case "ping":
      return Effect.succeed(reply({}))
    case "tools/list":
      return Effect.succeed(reply({ tools: TOOLS }))
    case "tools/call": {
      const name = String(req.params?.name ?? "")
      const path = toolPath(name, (req.params?.arguments as Record<string, unknown>) ?? {})
      if (!path) return Effect.succeed(error(-32602, "Unknown tool " + name))
      return backend.get(path).pipe(
        Effect.map((data) =>
          reply({
            content: [
              {
                type: "text",
                text: name === "agentdesk_brief" ? String((data as { content: string }).content) : JSON.stringify(data, null, 1)
              }
            ]
          })
        ),
        Effect.catch((e) => Effect.succeed(reply({ content: [{ type: "text", text: e.message }], isError: true })))
      )
    }
  }
  return Effect.succeed(error(-32601, "Method not found: " + req.method))
}

/** Serve newline-delimited JSON-RPC on stdin/stdout until stdin closes. */
export const serveMcp = (backend: McpBackend) =>
  Stream.fromAsyncIterable(createInterface({ input: process.stdin, crlfDelay: Infinity }), (e) => e).pipe(
    Stream.runForEach((line) =>
      Effect.gen(function* () {
        if (!line.trim()) return
        let req: Request
        try {
          req = JSON.parse(line) as Request
        } catch {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }) + "\n")
          return
        }
        const res = yield* handleMcp(req, backend)
        if (res) process.stdout.write(JSON.stringify(res) + "\n")
      })
    ),
    Effect.orDie
  )
