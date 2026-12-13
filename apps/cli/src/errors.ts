import { Runtime, Schema } from "effect"

/** Stable exit codes: scripts and agents branch on these, so never renumber them. */
export const Exit = {
  ok: 0,
  failed: 1,
  usage: 2,
  /** The target does not exist or matches more than one thing. */
  target: 3,
  /** No daemon is running or it refused the token. */
  unreachable: 4,
  /** The agent stopped to wait for an approval. */
  blocked: 5,
  interrupted: 130
} as const

/** Every expected CLI failure: a message for people, a stable exit code for scripts. */
export class CliFailure extends Schema.TaggedError<CliFailure>()("CliFailure", {
  message: Schema.String,
  code: Schema.Number,
  details: Schema.optional(Schema.Unknown)
}) {
  override get [Runtime.errorExitCode]() {
    return this.code
  }
}

export const fail = (message: string, code: number, details?: unknown) => new CliFailure({ message, code, details })
