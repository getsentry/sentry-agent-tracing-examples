# Comment for #27322: where the fix goes, a workaround, and the `ToolLoopAgent` gap

**Target repo:** `getsentry/sentry-javascript`
**Status:** draft comment for getsentry/sentry-javascript#27322, do not post without repo owner approval
**Kind:** feature request
**Versions:** `@sentry/nextjs` 11.24.0 with `ai` 7.1.3; `@sentry/node` 11.26.0 with `ai` 7.1.4. Source unchanged at 11.27.0 (latest). Checked 2026-12-11.

## Problem
Already described in [#27322](https://github.com/getsentry/sentry-javascript/issues/27322) ("Set `gen_ai.function_id` on every Vercel AI span"). This comment adds only what the issue lacks: where the value already is, the lines to change, a workaround users can apply today, and one case the fix won't cover.

## Steps to reproduce
Any `streamText` or `generateText` call with `telemetry: { functionId: "shopping-assistant" }` and one tool call. Running app: https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/chat/js-ai-sdk

## Expected
As in #27322.

## Actual
As in #27322: only `invoke_agent shopping-assistant` has `gen_ai.function_id`.

## Cause
The data is already there. The AI SDK copies `functionId` onto every `ai:telemetry` channel event, including model-call and tool events (`augmentEvent` in `ai` 7.1.4, `dist/default-stop-condition-*.js`). The integration reads it only in [`buildInvokeAgentSpan`](https://github.com/getsentry/sentry-javascript/blob/11.27.0/packages/server-utils/src/integrations/vercel-ai/vercel-ai-dc-subscriber.ts#L678). [`buildModelCallSpan`](https://github.com/getsentry/sentry-javascript/blob/11.27.0/packages/server-utils/src/integrations/vercel-ai/vercel-ai-dc-subscriber.ts#L707) and [`buildToolSpan`](https://github.com/getsentry/sentry-javascript/blob/11.27.0/packages/server-utils/src/integrations/vercel-ai/vercel-ai-dc-subscriber.ts#L726) could set `gen_ai.function_id` from `event.functionId` the same way.

## Workaround
```ts
Sentry.init({
  dsn: process.env.SENTRY_DSN,
  tracesSampleRate: 1,
  integrations: [
    Sentry.vercelAIIntegration({
      onSpanStart: (span, { event }) => {
        if (typeof event.functionId === "string") span.setAttribute("gen_ai.function_id", event.functionId);
      },
    }),
  ],
});
```
Read from the source (the hook gets `{ type, event }` with the channel event); not tried in a run.

## Who it affects
Same as #27322. One gap the fix won't close: `ToolLoopAgent` passes its `id` to `generateText` but the AI SDK doesn't put it in telemetry, so its span is a bare `invoke_agent` with no `gen_ai.function_id`. Until vercel/ai sends it, users can set `telemetry: { functionId: "billing-agent" }` in the `ToolLoopAgent` settings. Example: https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/classifier/js-ai-sdk-decide
