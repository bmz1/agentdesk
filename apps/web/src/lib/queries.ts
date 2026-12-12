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
  info: () => queryOptions({ queryKey: ["info"], queryFn: api.info }),
  projects: () => queryOptions({ queryKey: ["projects"], queryFn: api.projects }),
  project: (id: string) => queryOptions({ queryKey: ["projects", id], queryFn: () => api.project(id) }),
  projectWorkspaces: (id: string) => queryOptions({ queryKey: ["projects", id, "workspaces"], queryFn: () => api.projectWorkspaces(id) }),
  harnesses: () => queryOptions({ queryKey: ["harnesses"], queryFn: () => api.harnesses(false) }),
  harnessSettings: () => queryOptions({ queryKey: ["settings", "harnesses"], queryFn: api.harnessSettings }),
  limits: () => queryOptions({ queryKey: ["limits"], queryFn: api.limits })
}

export const subscribeNotices = (onStatus?: (connected: boolean) => void) =>
  subscribeSse(
    () => "/events",
    (msg) => {
      if (msg.event !== "notice" || !msg.data) return
      const notice = JSON.parse(msg.data) as ChangeNotice
      switch (notice.topic) {
        case "projects":
          void queryClient.invalidateQueries({ queryKey: ["projects"] })
          break
        case "settings":
          void queryClient.invalidateQueries({ queryKey: ["settings"] })
          break
        case "limits":
          void queryClient.invalidateQueries({ queryKey: ["limits"] })
          break
        default:
          if (notice.projectId) {
            void queryClient.invalidateQueries({ queryKey: ["projects", notice.projectId] })
          }
          break
      }
    },
    { onStatus }
  )
