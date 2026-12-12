# A failed model call inside AI SDK `streamText` creates no Sentry issue

**Target repo:** `getsentry/sentry-javascript`
**Status:** draft (do not file without repo owner approval)
**Kind:** bug
**Versions:** `@sentry/node` 11.26.0 with `ai` 7.1.4. First seen in a Next.js route with `@sentry/nextjs` 11.24.0 and `ai` 7.1.3. Source unchanged at 11.27.0 (latest). Checked 2026-12-11.

## Problem
When the model provider fails (for example HTTP 500) during `streamText`, the user sees an error, but Sentry gets no error event. The `generate_content` span is marked failed, so the failure shows only to someone who opens that trace; no issue, no alert. A tool that throws, by contrast, does create an issue (mechanism `auto.ai.vercelai`, `handled: false`). This needs a decision on capture policy, below. No existing issue found.

## Steps to reproduce
Dependencies: `@sentry/node@11.26.0`, `ai@7.1.4`, `@openrouter/ai-sdk-provider@3.1.0`. Run with `node --import ./instrument.mjs app.ts`.
```ts
// instrument.mjs
import * as Sentry from "@sentry/node";
Sentry.init({ dsn: process.env.SENTRY_DSN, tracesSampleRate: 1 });

// app.ts: the provider's endpoint always answers HTTP 500
import * as Sentry from "@sentry/node";
import { streamText } from "ai";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
const failingFetch: typeof fetch = async () =>
  new Response(JSON.stringify({ error: { message: "upstream down", code: 500 } }),
    { status: 500, headers: { "content-type": "application/json" } });
const model = createOpenRouter({ apiKey: "test", fetch: failingFetch })("anthropic/claude-haiku-5.5");

const result = streamText({ model, maxRetries: 0, prompt: "hi" });
await result.consumeStream(); // resolves; the error goes to onError (default: console.error)
await Sentry.flush(2000);
```
Running app (with the workaround in place): https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/chat/js-ai-sdk

## Expected
One Sentry error event for the provider error (`AI_APICallError`), `handled: false`, mechanism `auto.ai.vercelai`, in the `generate_content` span's trace.

## Actual
`generate_content` has error status (the provider's message as status message) and `error.type` set to the error's name. No error event, no issue.

## Cause
The integration subscribes to the AI SDK's `ai:telemetry` channel with [`bindTracingChannelToSpan`](https://github.com/getsentry/sentry-javascript/blob/11.27.0/packages/server-utils/src/integrations/vercel-ai/vercel-ai-dc-subscriber.ts#L365) and does not pass `captureError`. So when a model call fails, [`annotateSpanError`](https://github.com/getsentry/sentry-javascript/blob/11.27.0/packages/server-utils/src/tracing-channel.ts#L133-L143) only sets status and `error.type`; it calls `captureException` only when `captureError` is set. Tool errors are captured on a separate path ([`captureToolError`](https://github.com/getsentry/sentry-javascript/blob/11.27.0/packages/server-utils/src/integrations/vercel-ai/vercel-ai-dc-subscriber.ts#L1062)).

Capture policy to decide:
- **Why unhandled.** `streamText` never throws. It passes the error to `onError`, whose default only calls `console.error`, and the route has already returned a 200 stream. No app code ever gets the error as an exception, the same situation as a throwing tool, which the integration already reports as `handled: false`.
- **Avoiding duplicates.** Apps that already call `captureException` in `onError` would report it twice. `@sentry/core` drops a second capture of the same error object (`__sentry_captured__`, `checkOrSetAlreadyCaught`), so they get one event if the AI SDK passes the same object to the channel and to `onError` (not verified; with retries the SDK wraps errors in `RetryError`). An integration option to turn capture off would cover the rest.

## Workaround
```ts
streamText({ ..., onError: ({ error }) => Sentry.captureException(error) });
```

## Who it affects
Every app that uses `streamText` with `@sentry/node` or `@sentry/nextjs`, the usual way to build a chat UI. Any provider outage, rate limit or bad request hits it. `generateText` rejects, so the app's own handler may report it; not checked.
