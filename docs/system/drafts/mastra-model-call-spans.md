# A Mastra agent gets one chat span for its whole run, not one per model call

**Target repo:** `getsentry/sentry-javascript`
**Status:** draft (do not file without repo owner approval)
**Kind:** feature request
**Versions:** `@sentry/node` 11.26.0 with `@mastra/core` 1.89.0 and `@mastra/observability` 1.25.1. Source unchanged at 11.27.0 (latest). Checked 2026-12-11.

## Problem
An agent that calls a tool makes at least two provider calls, but Sentry shows one `gen_ai.chat` span covering both, with their tokens added together, and the tool span inside it. Per-call latency, time to first token and per-call tokens are lost. A subagent's whole `invoke_agent` subtree also sits inside the parent's chat span, so summing time in chat spans counts it twice. [#23823](https://github.com/getsentry/sentry-javascript/pull/23823), which added the integration, left out Mastra's per-call spans on purpose: exporting them next to the run-level span "produced a duplicate nested `chat` per step". This proposes exporting the per-call span *instead of* the run-level one, which avoids that.

## Steps to reproduce
Dependencies: `@sentry/node@11.26.0`, `@mastra/core@1.89.0`, `@mastra/observability@1.25.1`, `@openrouter/ai-sdk-provider@3.1.0`, `zod@4`. The integration only makes spans when `@mastra/observability` is installed or the app passes an `Observability` to `new Mastra()` ([`mastra.ts` L359-L360 at 11.26.0](https://github.com/getsentry/sentry-javascript/blob/11.26.0/packages/server-utils/src/integrations/mastra.ts#L359-L360)), and Sentry must load before `@mastra/core`.
```ts
// instrument.mjs
import * as Sentry from "@sentry/node";
Sentry.init({ dsn: process.env.SENTRY_DSN, tracesSampleRate: 1 });

// app.ts, run with: node --import ./instrument.mjs app.ts   (Node 24)
import * as Sentry from "@sentry/node";
import { Agent } from "@mastra/core/agent";
import { Mastra } from "@mastra/core/mastra";
import { createTool } from "@mastra/core/tools";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { z } from "zod";

const model = createOpenRouter({ apiKey: process.env.OPENROUTER_API_KEY })("anthropic/claude-haiku-5.5");
const findVenue = createTool({ id: "findVenue", description: "Find a venue for a number of guests.",
  inputSchema: z.object({ guests: z.number() }), execute: async ({ guests }) => `Harbour Hall holds ${guests} guests.` });
const agent = new Agent({ id: "venue-agent", name: "venue-agent", model, tools: { findVenue },
  instructions: "Call findVenue once, then answer in one sentence." });
const mastra = new Mastra({ agents: { agent } });
await mastra.getAgent("agent").generate("Find a venue for 40 guests.");
await Sentry.flush(2000);
```
Running app with subagents: https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/multi-agent/js-mastra

## Expected
Token numbers are illustrative:
```
invoke_agent venue-agent                 input 820, output 52   (sum of the two calls)
├─ chat anthropic/claude-haiku-5.5       input 400, output 18   (call 1: asks for findVenue)
├─ execute_tool findVenue
└─ chat anthropic/claude-haiku-5.5       input 420, output 34   (call 2: writes the answer)
```

## Actual
```
invoke_agent venue-agent                 input 820, output 52
└─ chat anthropic/claude-haiku-5.5       input 820, output 52   (both calls)
   └─ execute_tool findVenue
```

## Cause
[`MODEL_SPAN_TYPES`](https://github.com/getsentry/sentry-javascript/blob/11.27.0/packages/server-utils/src/ai/mastra/constants.ts#L59) maps only `model_generation` to `gen_ai.chat`. Mastra nests `model_generation > model_step > model_inference`. `model_generation` covers the whole loop; `model_inference` is the provider call "excluding processors and tool executions" and carries its own model, usage, finish reason and time to first token (`SpanType` and `ModelInferenceAttributes` in `@mastra/core` 1.89.0).

Proposed mapping, counting each call once: (1) map `model_inference` to `gen_ai.chat`. Don't export `model_generation` or `model_step`; the exporter already re-parents children of dropped spans onto the nearest exported ancestor, so tool spans and subagents land beside the chat spans under `invoke_agent`; (2) roll each inference's usage up to the nearest `invoke_agent` (today `_rollUpToParentAgent` does this from `model_generation`). The agent gets the same total as now; the per-call spans add up to it; no chat span repeats another's tokens.

## Workaround
None.

## Who it affects
Every `@sentry/node` user whose Mastra agents use tools or subagents. Every such run hits it.
