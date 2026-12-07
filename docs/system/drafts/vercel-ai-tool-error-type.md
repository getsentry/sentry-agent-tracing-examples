# Draft upstream issue: Set `error.type` on failed `execute_tool` spans in Vercel AI integration

**Target repo:** `getsentry/sentry-javascript`
**Status:** draft (do not file without repo owner approval)

## Summary

In `@sentry/nextjs` / `@sentry/node` 11.23.0 (`packages/server-utils/src/integrations/vercel-ai/vercel-ai-dc-subscriber.ts`), `captureToolError` sets `span.setStatus({ code: SPAN_STATUS_ERROR, message })` on `gen_ai.execute_tool` spans when a tool execution throws, and captures the exception event, but does not set `error.type` on the span (`error.type` is required by Sentry GenAI conventions on failed tool spans).

## Expected behavior

Set `error.type` (e.g., `error.name` or `"Error"` / `"tool_error"`) on the failed `gen_ai.execute_tool` span alongside `SPAN_STATUS_ERROR`.
