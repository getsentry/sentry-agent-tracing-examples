# Failed Vercel AI SDK tool spans have no `error.type`

**Target repo:** `getsentry/sentry-javascript`
**Status:** draft (do not file without repo owner approval)
**Kind:** bug
**Versions:** `@sentry/node` 11.26.0 with `ai` 7.1.4. First seen with `@sentry/nextjs` 11.24.0 and `ai` 7.1.3. Source unchanged at 11.27.0 (latest). Checked 2026-12-11.

## Problem
When a tool's `execute` throws, the `gen_ai.execute_tool` span gets an error status and Sentry captures the exception, but the span has no `error.type`. Sentry's agent-tracing docs say a failed operation should [set `error.type`](https://github.com/getsentry/sentry-docs/blob/master/includes/agent-tracing/manual-instrumentation.mdx) to a low-cardinality error code or class. Without it you can't group or filter failed tool calls by kind of error. Failed model-call spans from the same integration do get `error.type`. No existing issue found.

## Steps to reproduce
Dependencies: `@sentry/node@11.26.0`, `ai@7.1.4`, `@openrouter/ai-sdk-provider@3.1.0`, `zod@4`. Run with `node --import ./instrument.mjs app.ts`.
```ts
// instrument.mjs
import * as Sentry from "@sentry/node";
Sentry.init({ dsn: process.env.SENTRY_DSN, tracesSampleRate: 1 });

// app.ts
import * as Sentry from "@sentry/node";
import { generateText, tool, isStepCount } from "ai";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { z } from "zod";
const model = createOpenRouter({ apiKey: process.env.OPENROUTER_API_KEY })("anthropic/claude-haiku-5.5");

class PaymentNotFoundError extends Error { name = "PaymentNotFoundError"; }
await generateText({
  model,
  prompt: "Refund order 1042.",
  tools: { refundOrder: tool({ inputSchema: z.object({ orderId: z.string() }),
    execute: async () => { throw new PaymentNotFoundError("no payment"); } }) },
  toolChoice: { type: "tool", toolName: "refundOrder" }, // always call the tool
  stopWhen: isStepCount(1),
});
await Sentry.flush(2000);
```
Running app: https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/chat/js-ai-sdk

## Expected
`execute_tool refundOrder` has an error status and `error.type: "PaymentNotFoundError"`.

## Actual
`execute_tool refundOrder` has an error status with message `no payment`, and no `error.type`. The error event is captured (mechanism `auto.ai.vercelai`).

## Cause
In `ai` 7 a throwing tool doesn't fail the channel call; it returns a `tool-error` output. [`enrichSpanOnEnd`](https://github.com/getsentry/sentry-javascript/blob/11.27.0/packages/server-utils/src/integrations/vercel-ai/vercel-ai-dc-subscriber.ts#L762) then calls [`captureToolError`](https://github.com/getsentry/sentry-javascript/blob/11.27.0/packages/server-utils/src/integrations/vercel-ai/vercel-ai-dc-subscriber.ts#L1062-L1084), which sets the status and captures the exception but sets no attribute. The thrown-error path in `tracing-channel.ts` (`getErrorInfo`) sets `error.type` from `error.name`; `captureToolError` could do the same.

## Workaround
```ts
Sentry.init({ dsn: process.env.SENTRY_DSN, tracesSampleRate: 1, integrations: [
  Sentry.vercelAIIntegration({ onSpanEnd: (span, _call, result) => {
    const output = (result as any).response?.output;
    if (output?.type === "tool-error") span.setAttribute("error.type", output.error?.name ?? "Error");
  } }),
] });
```
Read from the source (the hook gets the channel result as `response`); not tried in a run.

## Who it affects
Every AI SDK user whose tools can throw, on `@sentry/node` or `@sentry/nextjs`. Every failed tool call hits it.

## Related MCP evidence for the repo owner

The [shared MCP client](../../../tools/checker/mcp-client/) found a second way an AI SDK tool can fail. Keep this separate from the thrown exception above when deciding what to report.

With `@ai-sdk/mcp` 2.0.114, `ai` 7.1.4 and `@sentry/node` 11.26.0, a missing order returns an MCP result with `isError: true`. The model receives “Unknown order”. The tool returns normally, so the client span shows `ok` with no `error.type`. The [MCP check](../../../tools/checker/contracts/rows/mcp.yaml) calls for error status and `error.type: "tool_error"`. This case needs a way to recognize an MCP error result. A general AI SDK tool may use a field named `isError` in ordinary data.

To reproduce locally, follow the [offline instructions](../../../tools/checker/mcp-client/README.md#try-both-scenarios-offline) and remove the `onSpanEnd` hook from the [client's Sentry setup](../../../tools/checker/mcp-client/instrument.mjs). Only `tool-failure` fails. Restoring the hook fixes the status and type on the existing span. The same result was observed with a real model and a local receiver on 2026-12-13.
