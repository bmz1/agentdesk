import type {
  BeadsStatus,
  BeadsSyncResult,
  Comparison,
  LaunchPlan,
  ProjectNode,
  BriefItem,
  ProjectGraph,
  TimelineEvent,
  ResearchItem,
  CompiledContext,
  ObservedSession,
  PinnedSource,
  ProjectIntake,
  StewardRun,
  NodeStatus,
  CreateProjectBody,
  DaemonInfo,
  Diff,
  HarnessDetection,
  HarnessRateLimits,
  HarnessSettings,
  Project,
  UpdateHarnessSettingsBody,
  UpdateProjectBody,
  Workspace
} from "@agentdesk/contracts"
import type { Connection } from "./connection"

let currentConnection: Connection | null = null

export const setConnection = (conn: Connection | null) => {
  currentConnection = conn
}

export const getConnection = (): Connection | null => currentConnection

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown
  ) {
    super(message)
  }
}

const request = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
  const conn = currentConnection
  if (!conn) throw new ApiError(0, "Disconnected", "Not connected to AgentDesk daemon")
  const res = await fetch(conn.url + path, {
    method,
    headers: {
      Authorization: `Bearer ${conn.token}`,
      ...(body !== undefined && { "Content-Type": "application/json" })
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  if (res.status === 204) return undefined as T
  const text = await res.text()
  const json = text ? (JSON.parse(text) as Record<string, unknown>) : undefined
  if (!res.ok) {
    throw new ApiError(res.status, String(json?.error ?? "Error"), String(json?.message ?? res.statusText), json?.details)
  }
  return json as T
}

export const api = {
  info: () => request<DaemonInfo>("GET", "/info"),
  harnesses: (refresh = false) => request<ReadonlyArray<HarnessDetection>>("GET", `/harnesses/detect${refresh ? "?refresh=1" : ""}`),
  limits: () => request<ReadonlyArray<HarnessRateLimits>>("GET", "/limits"),
  harnessSettings: () => request<HarnessSettings>("GET", "/settings/harnesses"),
  updateHarnessSettings: (body: UpdateHarnessSettingsBody) => request<HarnessSettings>("PATCH", "/settings/harnesses", body),

  graph: (id: string) => request<ProjectGraph>("GET", "/projects/" + id + "/graph"),
  timeline: (id: string) => request<TimelineEvent[]>("GET", "/projects/" + id + "/timeline?limit=500"),
  research: (id: string, query: string, history = false) =>
    request<ResearchItem[]>("GET", "/projects/" + id + "/research?q=" + encodeURIComponent(query) + (history ? "&history=1" : "")),
  brief: (id: string) => request<BriefItem[]>("GET", "/projects/" + id + "/brief"),
  sources: (id: string) => request<PinnedSource[]>("GET", "/projects/" + id + "/sources"),
  sessions: (id: string) => request<ObservedSession[]>("GET", "/projects/" + id + "/sessions"),
  attach: (id: string, sid: string, nodeId: string | null) =>
    request<ObservedSession>("PATCH", "/projects/" + id + "/sessions/" + sid, { nodeId }),
  context: (id: string, nodeId?: string) =>
    request<CompiledContext>("GET", "/projects/" + id + "/context" + (nodeId ? "?nodeId=" + nodeId : "")),
  intakes: (id: string) => request<ProjectIntake[]>("GET", "/projects/" + id + "/intakes"),
  intake: (id: string, rawInput: string) => request<ProjectIntake>("POST", "/projects/" + id + "/intakes", { rawInput }),
  retryIntake: (id: string, intake: string) => request<ProjectIntake>("POST", "/projects/" + id + "/intakes/" + intake + "/assemble"),
  runs: (id: string) => request<StewardRun[]>("GET", "/projects/" + id + "/steward"),
  fork: (id: string, node: string, title: string) =>
    request<{ node: ProjectNode; workspace: Workspace }>("POST", "/projects/" + id + "/nodes/" + node + "/fork", { title }),
  decide: (id: string, node: string, outcome: "winner" | "park" | "dead_end", reason?: string) =>
    request<ProjectNode>("POST", "/projects/" + id + "/nodes/" + node + "/decide", { outcome, reason }),
  launch: (id: string, node: string) => request<LaunchPlan>("POST", "/projects/" + id + "/nodes/" + node + "/launch", {}),
  compare: (id: string, compareNodeIds: string[]) =>
    request<StewardRun[]>("POST", "/projects/" + id + "/steward", { job: "compare", compareNodeIds }),
  comparisons: (id: string) => request<Comparison[]>("GET", "/projects/" + id + "/comparisons"),
  beads: (id: string) => request<BeadsStatus>("GET", "/projects/" + id + "/beads"),
  syncBeads: (id: string) => request<BeadsSyncResult>("POST", "/projects/" + id + "/beads/sync"),
  refreshSources: (id: string) => request<StewardRun[]>("POST", "/projects/" + id + "/steward", { job: "refresh_sources" }),
  acknowledgeDrift: (id: string, source: string) => request<PinnedSource>("POST", "/projects/" + id + "/sources/" + source + "/ack"),
  status: (id: string, node: string, status: NodeStatus) => request<unknown>("PATCH", "/projects/" + id + "/nodes/" + node, { status }),
  projects: () => request<ReadonlyArray<Project>>("GET", "/projects"),
  project: (id: string) => request<Project>("GET", `/projects/${id}`),
  createProject: (body: CreateProjectBody) => request<Project>("POST", "/projects", body),
  updateProject: (id: string, body: UpdateProjectBody) => request<Project>("PATCH", `/projects/${id}`, body),
  deleteProject: (id: string) => request<void>("DELETE", `/projects/${id}`),
  projectWorkspaces: (id: string) => request<ReadonlyArray<Workspace>>("GET", `/projects/${id}/workspaces`),
  workspaceDiff: (id: string) => request<Diff>("GET", `/workspaces/${id}/diff`),
  cleanupWorkspace: (id: string, force = false) => request<Workspace>("POST", `/workspaces/${id}/cleanup${force ? "?force=1" : ""}`)
}
