# A failed Flue tool call's span does not say what kind of error it was

**Target repo:** `getsentry/sentry-javascript`
**Status:** draft (do not file without repo owner approval)
**Kind:** bug
**Versions:** `@sentry/node` 11.24.0 (Flue code unchanged in 11.27.0), `@flue/runtime` and `@flue/cli` 2.3.1; checked 2026-12-11

## Problem
When a Flue tool throws, Sentry marks its `execute_tool` span as failed and captures an error event, but sets no `error.type` on the span. Sentry's own [manual instrumentation guide for AI agents](https://docs.sentry.io/platforms/javascript/guides/node/agent-tracing/manual-instrumentation/) asks for it: "If an operation fails, set the span status to `ERROR` and set `error.type` to a low-cardinality error code or exception class." Without it, failed tool calls can't be grouped or filtered by kind in span queries and dashboards. Flue's own OpenTelemetry tracing does set `error.type` on the same span. No existing issue or PR found.

## Steps to reproduce
```ts
'use agent'; // src/agents/poster.ts, with an OpenRouter provider registered
import { instrument, useModel, useTool } from '@flue/runtime';
import * as Sentry from '@sentry/node';
Sentry.init({ dsn: process.env.SENTRY_DSN, tracesSampleRate: 1.0 });
// `flue run` exits without flushing (separate issue), so flush first.
instrument({
  key: Symbol.for('app.sentry-flush'),
  observe: () => {},
  interceptor: (_operation, _ctx, next) => next(),
  async dispose() { await Sentry.flush(5000); },
});
instrument(Sentry.createFlueInstrumentation());

export function Poster() {
  useModel('openrouter/x-ai/grok-4.5');
  useTool({
    name: 'post_review', description: 'Post the review.',
    async run() { throw new TypeError('GitHub rejected the comment'); },
  });
  return 'You post reviews.';
}
```
```sh
NODE_OPTIONS='--import=@sentry/node/import' flue run src/agents/poster.ts --message 'Call post_review once.'
```
Example: https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/background/js-flue (its tool throws a plain `Error` when GitHub answers 401, so there the value would be `Error`).

## Expected
The `execute_tool post_review` span has error status and `error.type: "TypeError"`.

## Actual
Captured from the run above: the span has error status and no `error.type`. The linked error event has type `TypeError`, so the SDK already knows the name.

## Cause
Flue keeps the thrown error's name: its `classifyError` (in `dist/errors-*.mjs` of `@flue/runtime` 2.3.1) turns this throw into `errorInfo: { type: 'TypeError', name: 'TypeError', message, stack }` on the `tool` observation. `endToolSpan` sets the status and calls `captureToolError`, which rebuilds the error with `errorInfo.name ?? errorInfo.type ?? 'Error'` for the event but never writes that name to the span ([flue/utils.ts#L62-L81](https://github.com/getsentry/sentry-javascript/blob/11.24.0/packages/server-utils/src/ai/flue/utils.ts#L62-L81), [#L143-L146](https://github.com/getsentry/sentry-javascript/blob/11.24.0/packages/server-utils/src/ai/flue/utils.ts#L143-L146)). Flue's own tracer (`dist/tracing-*.mjs`) sets `error.type` from `errorInfo.type` on failed tool spans.

## Workaround
Untested sketch using the integration's `onSpanEnd` hook, which gets Flue's `errorInfo` as `error` for a failed tool:
```ts
instrument(Sentry.createFlueInstrumentation({
  onSpanEnd(span, call, { error }) {
    if (call.operation === 'execute_tool' && error) {
      const info = error as { name?: string; type?: string };
      span.setAttribute('error.type', info.name ?? info.type ?? 'Error');
    }
  },
}));
```

## Who it affects
Flue 2.x apps traced with `createFlueInstrumentation()`, on every failed tool call.
