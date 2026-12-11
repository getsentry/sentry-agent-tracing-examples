# Vercel AI SDK model-call and tool spans don't say which agent they belong to

**Target repo:** `getsentry/sentry-javascript`
**Status:** draft (do not file without repo owner approval)
**Versions:** `@sentry/nextjs` 11.24.0 with `ai` 7.1.3; `@sentry/node` 11.26.0 with `ai` 7.1.4. Source unchanged at 11.27.0 (latest). Checked 2026-12-11.

## Problem
`telemetry.functionId` names the agent only on the `gen_ai.invoke_agent` span. Its child `gen_ai.generate_content` and `gen_ai.execute_tool` spans carry neither `gen_ai.agent.name` nor `gen_ai.function_id`, so in Sentry you can't filter model calls or tool calls by agent, or compare two agents' token use. [#20041](https://github.com/getsentry/sentry-javascript/issues/20041) (copy `functionId` into `gen_ai.agent.name`) was closed as not planned, because the product already reads `gen_ai.function_id` as the agent name. That fallback still needs the attribute on the child spans. [#27325](https://github.com/getsentry/sentry-javascript/pull/27325) (in 11.27.0) already copies the parent's `functionId` onto `gen_ai.decide` spans.

## Steps to reproduce
```ts
import * as Sentry from "@sentry/node";
import { streamText, tool, isStepCount } from "ai";
import { z } from "zod";
Sentry.init({ dsn: process.env.SENTRY_DSN, tracesSampleRate: 1 });

const result = streamText({
  model, // any provider
  prompt: "What's the status of order 1042?",
  tools: { getOrder: tool({ inputSchema: z.object({ id: z.string() }), execute: async () => "shipped" }) },
  stopWhen: isStepCount(3),
  telemetry: { functionId: "shopping-assistant" },
});
await result.consumeStream();
```
Example in this repo: https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/chat/js-ai-sdk

## Expected
Every `gen_ai.generate_content` and `gen_ai.execute_tool` span under `invoke_agent shopping-assistant` carries `gen_ai.function_id: "shopping-assistant"` (or `gen_ai.agent.name`), so the AI Agents views can group them under the agent.

## Actual
Only `invoke_agent shopping-assistant` has `gen_ai.function_id`. `generate_content <model>` and `execute_tool getOrder` have no agent attribute at all.

## Cause
The AI SDK puts `functionId` on every `ai:telemetry` channel event, including model-call and tool events (`augmentEvent` in `ai` 7.1.4). The integration reads it only for the agent span: [`buildInvokeAgentSpan`](https://github.com/getsentry/sentry-javascript/blob/11.27.0/packages/server-utils/src/integrations/vercel-ai/vercel-ai-dc-subscriber.ts#L678) sets `gen_ai.function_id`, while [`buildModelCallSpan`](https://github.com/getsentry/sentry-javascript/blob/11.27.0/packages/server-utils/src/integrations/vercel-ai/vercel-ai-dc-subscriber.ts#L707) and [`buildToolSpan`](https://github.com/getsentry/sentry-javascript/blob/11.27.0/packages/server-utils/src/integrations/vercel-ai/vercel-ai-dc-subscriber.ts#L726) don't.

## Workaround
```ts
Sentry.vercelAIIntegration({
  onSpanStart: (span, { event }) => {
    if (typeof event.functionId === "string") span.setAttribute("gen_ai.function_id", event.functionId);
  },
});
```
Not tried in a run; read from the source above.

## Who it affects
Everyone who uses `streamText`/`generateText` with `telemetry.functionId`, and anyone with more than one agent. Users of `ToolLoopAgent` see an extra gap that this fix won't close: the AI SDK doesn't send the agent's `id` in its telemetry, so the span is named just `invoke_agent` and has no `gen_ai.function_id`. Until vercel/ai sends it, set `telemetry: { functionId: "billing-agent" }` in the `ToolLoopAgent` settings. Example: https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/classifier/js-ai-sdk-decide
