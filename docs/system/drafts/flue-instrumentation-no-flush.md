# A `flue run` job traced with `createFlueInstrumentation()` sends nothing to Sentry

**Target repo:** `getsentry/sentry-javascript`
**Status:** draft (do not file without repo owner approval)
**Versions:** `@sentry/node` 11.24.0 (Flue code unchanged in 11.27.0), `@flue/runtime` and `@flue/cli` 2.3.1; checked 2026-12-11

## Problem
`flue run` is how a Flue agent runs as a one-off job, such as a CI step or a cron task: it sends one message, prints the reply and calls `process.exit()`. With the setup on the [Flue manual setup page](https://docs.sentry.io/platforms/javascript/guides/flue/manual-setup/), a review job of a few seconds (3 agent spans, 6 model calls, 4 tool calls) delivered 0 envelopes to Sentry: spans still in the buffer at exit are lost. The docs don't mention flushing. No existing issue or PR found.

## Steps to reproduce
```ts
// src/agents/hello.ts
'use agent';
import { instrument, useModel } from '@flue/runtime';
import * as Sentry from '@sentry/node';
Sentry.init({ dsn: process.env.SENTRY_DSN, tracesSampleRate: 1.0 });
instrument(Sentry.createFlueInstrumentation());

export function Hello() {
  useModel('openrouter/x-ai/grok-4.5'); // any configured provider
  return 'Say hello.';
}
```
Run `NODE_OPTIONS='--import=@sentry/node/import' flue run src/agents/hello.ts` and look for the trace in Sentry.
Example: https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/background/js-flue

## Expected
The `gen_ai.invoke_agent`, `gen_ai.chat` and `gen_ai.execute_tool` spans of the run appear in Sentry.

## Actual
Nothing arrives. A local receiver standing in for Sentry got 0 envelopes from that run.

## Cause
- `@flue/cli` 2.3.1 awaits each instrumentation's `dispose()` when the run ends (`instrumentationOwner.dispose()` in `dist/run-bootstrap.mjs`), then calls `process.exit()` for the `run` command (`dist/flue.js`).
- The `dispose()` of `createFlueInstrumentation()` ends open tool spans and clears its maps, but never calls `Sentry.flush()` ([flue/index.ts#L260-L267](https://github.com/getsentry/sentry-javascript/blob/11.24.0/packages/server-utils/src/ai/flue/index.ts#L260-L267)). Nothing else flushes before the exit.

## Workaround
Flue calls the disposers in reverse order of registration, so register a flushing one before Sentry's:
```ts
instrument({
  key: Symbol.for('app.sentry-flush'),
  observe: () => {},
  interceptor: (_operation, _ctx, next) => next(),
  async dispose() {
    await Sentry.flush(5000);
  },
});
instrument(Sentry.createFlueInstrumentation());
```
Flue's own `flue add tooling sentry` blueprint does the same (`await Sentry.flush(2000)` in its `dispose`, per `docs/ecosystem/tooling/sentry.md` in `@flue/cli` 2.3.1).

## Who it affects
Everyone who runs Flue 2.x agents with `flue run` (CI jobs, cron tasks, scripts). A long-running Flue server is not affected the same way. Flue 3 (in beta) removes this instrumentation API.
