import { Intakes } from "./services/intakes"
import { type HarnessAdapter, NodeProcessLayer } from "@agentdesk/harness-core"
import { Layer, ManagedRuntime } from "effect"
import { DaemonConfigLive, type DaemonConfigShape } from "./config"
import { ObservabilityLive } from "./observability"
import { Observer } from "./services/observer"
import { Steward } from "./services/steward"
import { Graph } from "./services/graph"
import { Timeline } from "./services/timeline"
import { Research } from "./services/research"
import { Memory } from "./services/memory"
import { Sources } from "./services/sources"
import { Variants } from "./services/variants"
import { Beads } from "./services/beads"
import { ContextCompiler } from "./services/context-compiler"
import { Database } from "./services/database"
import { HarnessSettings } from "./services/harness-settings"
import { HarnessesLive } from "./services/harnesses"
import { Limits } from "./services/limits"
import { Maintenance } from "./services/maintenance"
import { Notices } from "./services/notices"
import { ProjectsLive } from "./services/projects"
import { WorkspacesLive } from "./services/workspaces"

export interface AppLayerOptions {
  readonly adapters?: ReadonlyArray<HarnessAdapter>
}

/**
 * The daemon's explicit Effect service graph, from platform services up to project & workspace state.
 */
export const makeAppLayer = (config: DaemonConfigShape, options: AppLayerOptions = {}) => {
  const platform = Layer.mergeAll(DaemonConfigLive(config), NodeProcessLayer, ObservabilityLive(config))
  const base = Layer.mergeAll(Database.layer, Notices.layer).pipe(Layer.provideMerge(platform))
  const infra = Layer.mergeAll(HarnessSettings.layer, Limits.layer).pipe(Layer.provideMerge(base))
  const core = Layer.mergeAll(
    Graph.layer,
    Research.layer,
    Memory.layer,
    Sources.layer,
    Timeline.layer,
    ProjectsLive,
    WorkspacesLive,
    HarnessesLive(options.adapters),
    Maintenance.layer
  ).pipe(Layer.provideMerge(infra))
  const compiler = Layer.merge(ContextCompiler.layer, Beads.layer).pipe(Layer.provideMerge(core))
  const steward = Layer.merge(Steward.layer, Variants.layer).pipe(Layer.provideMerge(compiler))
  return Layer.merge(Observer.layer, Intakes.layer).pipe(Layer.provideMerge(steward))
}

export type AppLayer = ReturnType<typeof makeAppLayer>
export type AppServices = Layer.Success<AppLayer>
export type AppRuntime = ManagedRuntime.ManagedRuntime<AppServices, Layer.Error<AppLayer>>

export const makeRuntime = (config: DaemonConfigShape, options: AppLayerOptions = {}): AppRuntime =>
  ManagedRuntime.make(makeAppLayer(config, options))
