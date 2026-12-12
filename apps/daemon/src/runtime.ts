import { type HarnessAdapter, NodeProcessLayer } from "@agentdesk/harness-core"
import { Layer, ManagedRuntime } from "effect"
import { DaemonConfigLive, type DaemonConfigShape } from "./config"
import { ObservabilityLive } from "./observability"
import { Activity } from "./services/activity"
import { ApprovalsLive } from "./services/approvals"
import { AttachmentsLive } from "./services/attachments"
import { Database } from "./services/database"
import { EventLog } from "./services/event-log"
import { HarnessSettings } from "./services/harness-settings"
import { HarnessesLive } from "./services/harnesses"
import { Limits } from "./services/limits"
import { Maintenance } from "./services/maintenance"
import { MemoryLive } from "./services/memory"
import { Notices } from "./services/notices"
import { ProjectsLive } from "./services/projects"
import { SessionsLive } from "./services/sessions"
import { TicketsLive } from "./services/tickets"
import { WorkflowsLive, type WorkflowsOptions } from "./services/workflows"
import { WorkspacesLive } from "./services/workspaces"

export interface AppLayerOptions {
  readonly adapters?: ReadonlyArray<HarnessAdapter>
  readonly workflows?: WorkflowsOptions
}

/**
 * The daemon's explicit dependency graph, from platform services
 * (process spawner, config, observability) up to the workflow engine.
 */
export const makeAppLayer = (config: DaemonConfigShape, options: AppLayerOptions = {}) => {
  const platform = Layer.mergeAll(DaemonConfigLive(config), NodeProcessLayer, ObservabilityLive(config))
  const base = Layer.mergeAll(Database.layer, Notices.layer).pipe(Layer.provideMerge(platform))
  const infra = Layer.mergeAll(EventLog.layer, HarnessSettings.layer, Activity.layer, Limits.layer, AttachmentsLive).pipe(
    Layer.provideMerge(base)
  )
  const domain = Layer.mergeAll(
    ProjectsLive,
    TicketsLive,
    ApprovalsLive,
    WorkspacesLive,
    HarnessesLive(options.adapters),
    Maintenance.layer
  ).pipe(Layer.provideMerge(infra))
  const memory = MemoryLive.pipe(Layer.provideMerge(domain))
  const sessions = SessionsLive.pipe(Layer.provideMerge(memory))
  return WorkflowsLive(options.workflows).pipe(Layer.provideMerge(sessions))
}

export type AppLayer = ReturnType<typeof makeAppLayer>
export type AppServices = Layer.Success<AppLayer>
export type AppRuntime = ManagedRuntime.ManagedRuntime<AppServices, Layer.Error<AppLayer>>

export const makeRuntime = (config: DaemonConfigShape, options: AppLayerOptions = {}): AppRuntime =>
  ManagedRuntime.make(makeAppLayer(config, options))
