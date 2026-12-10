# Draft upstream issue: Set `error.type` on failed `execute_tool` spans in the Flue integration

**Target repo:** `getsentry/sentry-javascript`
**Status:** draft (do not file without repo owner approval)
**Found in:** `examples/background/js-flue` (`@sentry/node` 11.24.0, `@flue/runtime` 2.3.1)

## Summary

When a Flue tool throws, `endToolSpan` in `packages/server-utils/src/ai/flue/utils.ts` sets the span status to `internal_error` and captures the error from `observation.errorInfo`, but sets no `error.type` on the `gen_ai.execute_tool` span. The conventions ask for `error.type` on failed tool spans, and the Tool Errors widget groups by it. Same gap as the Vercel AI integration ([`vercel-ai-tool-error-type.md`](vercel-ai-tool-error-type.md)).

## Expected behavior

Set `error.type` from `errorInfo.name ?? errorInfo.type` (Flue's classifier, for example `operation_failed`), falling back to `"Error"`.
