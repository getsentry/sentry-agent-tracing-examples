# Draft upstream issue: Capture provider errors from AI SDK `streamText` automatically

**Target repo:** `getsentry/sentry-javascript`
**Status:** draft (do not file without repo owner approval)
**Related PRD backlog:** B7 (`docs/examples-prd.md`)

## Summary

When a model provider returns HTTP 500 during `ai` 7.1.1 `streamText()`, `streamText()` resolves and emits the error through the stream / `onError` callback rather than throwing synchronously or rejecting the `POST` handler. `@sentry/nextjs` 11.23.0's `vercelAIIntegration` marks the `gen_ai.generate_content` span with error status, but does not emit an error event (unlike thrown tool errors, which it captures with mechanism `auto.ai.vercelai`).

## Workaround required today

Apps must wire `streamText({ onError: ({ error }) => Sentry.captureException(error) })` so provider 5xx errors create a Sentry issue in the turn's trace.
