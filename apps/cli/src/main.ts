import { BunRuntime, BunServices } from "@effect/platform-bun"
import { Effect, Exit, Layer, Runtime } from "effect"
import { CliEnv } from "./client"
import { program } from "./commands"

// Built with `bun build --compile --bytecode` into one native binary (see build.ts).
program(process.argv.slice(2)).pipe(
  Effect.provide(Layer.mergeAll(BunServices.layer, CliEnv.process)),
  BunRuntime.runMain({
    disableErrorReporting: true,
    // `program` renders its own errors and returns the exit code; interruption (Ctrl-C) still exits 130.
    teardown: (exit, onExit) => (Exit.isSuccess(exit) ? onExit(exit.value as number) : Runtime.defaultTeardown(exit, onExit))
  })
)
