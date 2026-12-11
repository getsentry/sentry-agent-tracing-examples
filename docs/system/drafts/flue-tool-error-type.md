# A failed Flue tool call's span does not say what kind of error it was

**Target repo:** `getsentry/sentry-javascript`
**Status:** draft (do not file without repo owner approval)
**Versions:** `@sentry/node` 11.24.0 (Flue code unchanged in 11.27.0), `@flue/runtime` 2.3.1; checked 2026-12-11

## Problem
When a Flue tool throws, Sentry marks its `gen_ai.execute_tool` span as failed and captures an error event, but sets no `error.type` on the span. `error.type` is the OpenTelemetry attribute that names the kind of failure. Without it, tool failures in span queries and dashboards can't be grouped or filtered by kind; you have to open each linked error. The Vercel AI integration has the same gap. No existing issue or PR found.

## Steps to reproduce
```ts
'use agent';
import { instrument, useModel, useTool } from '@flue/runtime';
import * as Sentry from '@sentry/node';
Sentry.init({ dsn: process.env.SENTRY_DSN, tracesSampleRate: 1.0 });
instrument(Sentry.createFlueInstrumentation());

export function Poster() {
  useModel('openrouter/x-ai/grok-4.5'); // any configured provider
  useTool({
    name: 'post_review', description: 'Post the review.',
    async run() { throw new TypeError('GitHub rejected the comment'); },
  });
  return 'Call post_review once.';
}
```
Run it and open the failed `execute_tool post_review` span.
Example: https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/background/js-flue

## Expected
The span has status `internal_error` and `error.type: "TypeError"`: the error's name, else Flue's error class from `errorInfo.type`, else `"Error"`. This is the same fallback the integration already uses to name the captured error.

## Actual
Status `internal_error` and a linked error event, but no `error.type` attribute.

## Cause
`endToolSpan` sets the status and calls `captureToolError`, which builds the error's name from `errorInfo.name ?? errorInfo.type ?? 'Error'`, but never writes it to the span ([flue/utils.ts#L62-L81](https://github.com/getsentry/sentry-javascript/blob/11.24.0/packages/server-utils/src/ai/flue/utils.ts#L62-L81), [#L143-L146](https://github.com/getsentry/sentry-javascript/blob/11.24.0/packages/server-utils/src/ai/flue/utils.ts#L143-L146)).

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
