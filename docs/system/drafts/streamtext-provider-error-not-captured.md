# A failed model call inside AI SDK `streamText` creates no Sentry issue

**Target repo:** `getsentry/sentry-javascript`
**Status:** draft (do not file without repo owner approval)
**Versions:** `@sentry/nextjs` 11.24.0 with `ai` 7.1.3 and Next.js 16.5.1. Source unchanged at 11.27.0 (latest). Checked 2026-12-11.

## Problem
When the model provider fails (for example an HTTP 500) during `streamText`, the user sees an error in the chat, but Sentry gets no error event. The `gen_ai.generate_content` span is marked as failed, so the failure shows only to someone who opens that trace; no issue is created and no alert fires. `streamText` doesn't throw: it hands the error to `onError` and the stream, so the route handler returns normally and no other Sentry handler sees it. A tool that throws, by contrast, does create an issue (mechanism `auto.ai.vercelai`). No existing issue found.

## Steps to reproduce
```ts
// app/api/chat/route.ts, with Sentry.init in sentry.server.config.ts (tracesSampleRate: 1)
import { streamText } from "ai";
export async function POST() {
  const result = streamText({
    model, // a provider whose endpoint returns HTTP 500
    maxRetries: 0,
    prompt: "hi",
  });
  return result.toUIMessageStreamResponse();
}
```
Example in this repo: https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/chat/js-ai-sdk

## Expected
One Sentry error event for the provider error (for example `AI_APICallError`), unhandled, with mechanism `auto.ai.vercelai`, linked to the `gen_ai.generate_content` span's trace.

## Actual
The `gen_ai.generate_content` span has an error status (the provider's message as status message, shown as `internal_error`) and `error.type` set to the error's name. No error event, no issue.

## Cause
The integration subscribes to the AI SDK's `ai:telemetry` channel with [`bindTracingChannelToSpan`](https://github.com/getsentry/sentry-javascript/blob/11.27.0/packages/server-utils/src/integrations/vercel-ai/vercel-ai-dc-subscriber.ts#L361) and does not pass `captureError`. So when a model call fails, before or during its stream, [`annotateSpanError`](https://github.com/getsentry/sentry-javascript/blob/11.27.0/packages/server-utils/src/tracing-channel.ts#L133) only sets the span's status and `error.type`; it calls `captureException` only when `captureError` is set. Tool errors are captured on a separate path ([`captureToolError`](https://github.com/getsentry/sentry-javascript/blob/11.27.0/packages/server-utils/src/integrations/vercel-ai/vercel-ai-dc-subscriber.ts#L1062)).

## Workaround
```ts
streamText({ ..., onError: ({ error }) => Sentry.captureException(error) });
```

## Who it affects
Every app that uses `streamText` with `@sentry/nextjs` or `@sentry/node`, which is the usual way to build a chat UI. Any provider outage, rate limit or bad request hits it. Whether `generateText` is affected was not checked: it rejects, so the app's own handler may report it.
