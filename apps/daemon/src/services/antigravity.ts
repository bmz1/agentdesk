import { findExecutable, HarnessError, runCommand, type HarnessAdapter } from "@agentdesk/harness-core"
import { Effect, Stream } from "effect"

const unsupported = new HarnessError({
  harness: "antigravity",
  reason: "unsupported",
  message: "Antigravity supports one read-only Steward turn"
})
// Never rely on the user's permission preset. Override permissions for this process only.
const settings = JSON.stringify({ permissions: { deny: ["write_file(*)", "command(*)", "unsandboxed(*)", "execute_url(*)", "mcp(*)"] } })

export const makeAntigravityAdapter = (binary = "agy"): HarnessAdapter => ({
  id: "antigravity",
  displayName: "Antigravity",
  capabilities: {
    planMode: "read_only",
    acceptEdits: "native",
    liveEffort: false,
    allowForSession: false,
    questions: false,
    cost: false,
    rateLimits: false
  },
  detect: Effect.sync(() => {
    const path = findExecutable(binary)
    return { id: "antigravity" as const, installed: !!path, binary: path }
  }),
  start: (input) =>
    Effect.gen(function* () {
      if (input.policy.permissionMode !== "plan" || !input.prompt || input.images?.length) return yield* unsupported
      const args = [
        "--print",
        "--mode",
        "plan",
        "--sandbox",
        "--disable-slash-commands",
        "--settings",
        settings,
        ...(input.policy.model ? ["--model", input.policy.model] : ["--effort", "low"])
      ]
      const result = yield* runCommand(binary, args, { cwd: input.cwd, env: input.policy.env, input: input.prompt, timeoutMs: 150000 })
      if (result.code !== 0)
        return yield* new HarnessError({
          harness: "antigravity",
          reason: result.code === null ? "timeout" : "spawn_failed",
          message: "agy print failed. Check installation, authentication and model settings."
        })
      return {
        harness: "antigravity" as const,
        pid: undefined,
        providerSessionId: Effect.succeed(undefined),
        events: Stream.fromIterable([
          { type: "message.completed" as const, text: result.stdout },
          { type: "turn.completed" as const, status: "success" as const }
        ]),
        interrupt: Effect.void,
        prompt: () => Effect.fail(unsupported),
        respondToApproval: () => Effect.fail(unsupported)
      }
    })
})
