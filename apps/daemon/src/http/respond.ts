import { Cause, Effect, Exit, Option, Schema } from "effect"
import type { Context } from "hono"
import type { ContentfulStatusCode } from "hono/utils/http-status"
import type { AppError } from "../errors"
import type { AppRuntime, AppServices } from "../runtime"
import { BadRequest } from "../errors"

interface ErrorBody {
  readonly status: ContentfulStatusCode
  readonly error: string
  readonly message: string
  readonly details?: unknown
}

/**
 * Exhaustive, type-checked mapping from every typed daemon failure to an HTTP
 * response. Adding a new error to `AppError` without handling it here is a
 * compile error.
 */
export const toHttpError = (e: AppError): ErrorBody => {
  switch (e._tag) {
    case "NotFound":
      return { status: 404, error: e._tag, message: e.message }
    case "BadRequest":
      return { status: 400, error: e._tag, message: e.message, details: e.details }
    case "Conflict":
      return { status: 409, error: e._tag, message: e.message }
    case "SchemaError":
      return { status: 400, error: "ValidationError", message: e.message }
    case "HarnessError":
      return {
        status: e.reason === "not_installed" || e.reason === "unsupported" ? 400 : 502,
        error: e._tag,
        message: e.message,
        details: { harness: e.harness, reason: e.reason }
      }
    case "PullRequestError":
      return { status: 502, error: e._tag, message: e.message }
    case "GitError":
      return { status: 500, error: e._tag, message: e.message, details: { command: e.command } }
    case "DbError":
      return { status: 500, error: e._tag, message: "Database error" }
  }
}

export class RawBody {
  constructor(
    readonly bytes: Uint8Array,
    readonly contentType: string,
    readonly cacheControl = "private, max-age=31536000, immutable"
  ) {}
}

export const makeResponder =
  (runtime: AppRuntime) =>
  async <A, E extends AppError>(c: Context, effect: Effect.Effect<A, E, AppServices>, status: ContentfulStatusCode = 200) => {
    const route = c.req.routePath
    const exit = await runtime.runPromiseExit(
      effect.pipe(
        Effect.tapCause((cause) => (Cause.hasDies(cause) ? Effect.logError("request defect", cause) : Effect.void)),
        Effect.withSpan(`HTTP ${c.req.method} ${route}`, {
          kind: "server",
          attributes: { "http.method": c.req.method, "http.route": route, "http.target": c.req.path }
        })
      ),
      { signal: c.req.raw.signal }
    )
    if (Exit.isSuccess(exit)) {
      if (exit.value instanceof RawBody) {
        return c.body(exit.value.bytes as Uint8Array<ArrayBuffer>, status, {
          "content-type": exit.value.contentType,
          "cache-control": exit.value.cacheControl,
          "x-content-type-options": "nosniff"
        })
      }
      return exit.value === undefined ? c.body(null, 204) : c.json(exit.value as object, status)
    }
    const failure = Cause.findErrorOption(exit.cause)
    if (Option.isSome(failure)) {
      const { status: code, ...body } = toHttpError(failure.value)
      return c.json(body, code)
    }
    return c.json(
      { error: "InternalError", message: Cause.hasInterruptsOnly(exit.cause) ? "Request interrupted" : "Unexpected error" },
      500
    )
  }

export const body = <A>(c: Context, schema: Schema.Decoder<A, never>): Effect.Effect<A, BadRequest | Schema.SchemaError> =>
  Effect.tryPromise({
    try: () => c.req.json() as Promise<unknown>,
    catch: () => new BadRequest({ message: "Request body must be valid JSON" })
  }).pipe(Effect.flatMap((raw) => Schema.decodeUnknownEffect(schema)(raw)))
