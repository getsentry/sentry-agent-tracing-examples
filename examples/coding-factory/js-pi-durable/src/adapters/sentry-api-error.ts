import * as Data from "effect/Data";
/** A failed Sentry call: `retryable` may pass later; `needs_you` won't until a person acts. */
export class SentryApiError extends Data.TaggedError("SentryApiError")<{
  readonly retry: "retryable" | "needs_you";
  readonly reason: string;
  readonly cause?: unknown;
}> {}
