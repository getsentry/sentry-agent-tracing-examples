# Failed Vercel AI SDK tool spans have no `error.type`

**Target repo:** `getsentry/sentry-javascript`
**Status:** draft (do not file without repo owner approval)
**Versions:** `@sentry/nextjs` 11.24.0 with `ai` 7.1.3. Source unchanged at 11.27.0 (latest). Checked 2026-12-11.

## Problem
When a tool's `execute` throws, the `gen_ai.execute_tool` span gets an error status and Sentry captures the exception, but the span has no `error.type`. Sentry's agent-tracing docs say a failed operation should [set `error.type`](https://github.com/getsentry/sentry-docs/blob/master/includes/agent-tracing/manual-instrumentation.mdx) to a low-cardinality error code or class. Without it you can't group or filter failed tool calls by kind of error in span search or dashboards. Failed model-call spans from the same integration do get `error.type`. No existing issue found.

## Steps to reproduce
```ts
import * as Sentry from "@sentry/node";
import { generateText, tool, isStepCount } from "ai";
import { z } from "zod";
Sentry.init({ dsn: process.env.SENTRY_DSN, tracesSampleRate: 1 });

class PaymentNotFoundError extends Error { name = "PaymentNotFoundError"; }
await generateText({
  model, // any provider that calls the tool
  prompt: "Refund order 1042.",
  tools: { refundOrder: tool({ inputSchema: z.object({ orderId: z.string() }), execute: async () => { throw new PaymentNotFoundError("no payment"); } }) },
  stopWhen: isStepCount(2),
});
```
Example in this repo: https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/chat/js-ai-sdk

## Expected
`execute_tool refundOrder` has an error status and `error.type: "PaymentNotFoundError"`.

## Actual
`execute_tool refundOrder` has an error status with message `no payment`, and no `error.type`. The error event is captured (mechanism `auto.ai.vercelai`).

## Cause
In `ai` 7 a throwing tool doesn't fail the channel call; it returns a `tool-error` output. [`enrichSpanOnEnd`](https://github.com/getsentry/sentry-javascript/blob/11.27.0/packages/server-utils/src/integrations/vercel-ai/vercel-ai-dc-subscriber.ts#L762) then calls [`captureToolError`](https://github.com/getsentry/sentry-javascript/blob/11.27.0/packages/server-utils/src/integrations/vercel-ai/vercel-ai-dc-subscriber.ts#L1062), which sets the status and captures the exception but sets no attributes. The thrown-error path in `tracing-channel.ts` (`getErrorInfo`) does set `error.type` from `error.name`; `captureToolError` could do the same.

## Workaround
```ts
Sentry.vercelAIIntegration({
  onSpanEnd: (span, _call, result) => {
    const output = (result as any).response?.output;
    if (output?.type === "tool-error") span.setAttribute("error.type", output.error?.name ?? "Error");
  },
});
```
Read from the source (the hook gets the channel result as `response`); not tried in a run.

## Who it affects
Every AI SDK user whose tools can throw, on `@sentry/node` or `@sentry/nextjs`. Every failed tool call hits it.
