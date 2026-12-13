import type { ChangeNotice } from "@agentdesk/contracts"
import { QueryClient, queryOptions } from "@tanstack/react-query"
import { api } from "./api"
import { subscribeSse } from "./sse"

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      retry: 1
    }
  }
})

export const q = {
  graph: (id: string) => queryOptions({ queryKey: ["projects", id, "graph"], queryFn: () => api.graph(id) }),
  timeline: (id: string) => queryOptions({ queryKey: ["projects", id, "timeline"], queryFn: () => api.timeline(id) }),
  sessions: (id: string) => queryOptions({ queryKey: ["projects", id, "sessions"], queryFn: () => api.sessions(id) }),
  intakes: (id: string) => queryOptions({ queryKey: ["projects", id, "intakes"], queryFn: () => api.intakes(id) }),
  sources: (id: string) => queryOptions({ queryKey: ["projects", id, "sources"], queryFn: () => api.sources(id) }),
  runs: (id: string) => queryOptions({ queryKey: ["projects", id, "runs"], queryFn: () => api.runs(id) }),
  research: (id: string, query = "", history = false) =>
    queryOptions({ queryKey: ["projects", id, "research", query, history], queryFn: () => api.research(id, query, history) }),
  comparisons: (id: string) => queryOptions({ queryKey: ["projects", id, "comparisons"], queryFn: () => api.comparisons(id) }),
  beads: (id: string) => queryOptions({ queryKey: ["projects", id, "beads"], queryFn: () => api.beads(id) }),
  brief: (id: string) => queryOptions({ queryKey: ["projects", id, "brief"], queryFn: () => api.brief(id) }),
  context: (id: string, nodeId?: string) =>
    queryOptions({ queryKey: ["projects", id, "context", nodeId], queryFn: () => api.context(id, nodeId) }),
  diff: (id: string, ws: string) =>
    queryOptions({ queryKey: ["projects", id, "diff", ws], queryFn: () => api.workspaceDiff(ws), enabled: !!ws }),
  info: () => queryOptions({ queryKey: ["info"], queryFn: api.info }),
  projects: () => queryOptions({ queryKey: ["projects"], queryFn: api.projects }),
  project: (id: string) => queryOptions({ queryKey: ["projects", id], queryFn: () => api.project(id) }),
  projectWorkspaces: (id: string) => queryOptions({ queryKey: ["projects", id, "workspaces"], queryFn: () => api.projectWorkspaces(id) }),
  harnesses: () => queryOptions({ queryKey: ["harnesses"], queryFn: () => api.harnesses(false) }),
  harnessSettings: () => queryOptions({ queryKey: ["settings", "harnesses"], queryFn: api.harnessSettings }),
  limits: () => queryOptions({ queryKey: ["limits"], queryFn: api.limits })
}

// A single transaction can publish several topics. Batch those invalidations so each
// mounted query (especially the Git-backed context preview) refetches only once.
export function subscribeNotices(onStatus?: (connected: boolean) => void) {
  const keys = new Map<string, string[]>()
  let pending: ReturnType<typeof setTimeout> | undefined
  const invalidate = (key: string[]) => {
    keys.set(JSON.stringify(key), key)
    pending ??= setTimeout(() => {
      for (const queryKey of keys.values())
        void queryClient.invalidateQueries({ queryKey, exact: queryKey.length === 1 && queryKey[0] === "projects" })
      keys.clear()
      pending = undefined
    }, 30)
  }
  const close = subscribeSse(
    () => "/events",
    (msg) => {
      if (msg.event !== "notice" || !msg.data) return
      const { topic, projectId: id } = JSON.parse(msg.data) as ChangeNotice
      if (topic === "limits" || topic === "settings") {
        invalidate([topic])
        return
      }
      if (topic === "projects") invalidate(["projects"])
      if (!id) return
      if (topic === "projects") {
        invalidate(["projects", id])
        return
      }
      invalidate(["projects", id, topic === "steward" ? "runs" : topic])
      if (topic === "context" || topic === "graph") invalidate(["projects", id, "diff"])
    },
    {
      onStatus: (connected) => {
        onStatus?.(connected)
        if (connected) void queryClient.invalidateQueries({ queryKey: ["projects"] })
      }
    }
  )
  return () => {
    close()
    clearTimeout(pending)
  }
}
