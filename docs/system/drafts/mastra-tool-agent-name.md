# Mastra tool spans don't say which agent called the tool

**Target repo:** `getsentry/sentry-javascript`
**Status:** draft (do not file without repo owner approval)
**Kind:** bug
**Versions:** `@sentry/node` 11.26.0 with `@mastra/core` 1.89.0 and `@mastra/observability` 1.25.1. Source unchanged at 11.27.0 (latest). Checked 2026-12-11.

## Problem
`execute_tool` spans from the Mastra integration have no `gen_ai.agent.name`, although the `invoke_agent` and `chat` spans do. When several agents share a tool, you can't split its calls, errors or latency by agent. Labelled a bug because the SDK spec for the [Execute Tool span](https://github.com/getsentry/sentry-docs/blob/master/develop-docs/sdk/telemetry/traces/modules/ai-agents.mdx#execute-tool-span) says "Attribute `gen_ai.agent.name` is the name of the agent that invoked the tool", with no "if relevant". (The attribute file in sentry-conventions sets no per-span requirement.) Two open issues ask for the agent name on other Mastra span types: [#27366](https://github.com/getsentry/sentry-javascript/issues/27366) (classifier spans) and [#27367](https://github.com/getsentry/sentry-javascript/issues/27367) (model spans).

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
Running app: https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/multi-agent/js-mastra

## Expected
`execute_tool findVenue` carries `gen_ai.agent.name: "venue-agent"`, the name of the nearest `invoke_agent` ancestor.

## Actual
`execute_tool findVenue` has `gen_ai.tool.name: "findVenue"` and no `gen_ai.agent.name`.

## Cause
[`addToolAttributes`](https://github.com/getsentry/sentry-javascript/blob/11.27.0/packages/server-utils/src/ai/mastra/utils.ts#L241) sets only the tool's name, description, arguments and result. A tool span's own entity is the tool, so the agent name has to come from the nearest `agent_run` ancestor. The exporter already tracks open spans and walks to the nearest exported parent (`_spans` and `_resolveParentId()` in [`index.ts`](https://github.com/getsentry/sentry-javascript/blob/11.27.0/packages/server-utils/src/ai/mastra/index.ts#L305)), so it can look the agent up there.

## Workaround
None found.

## Who it affects
Mastra users with more than one agent, especially when agents share tools. Every tool call hits it; it matters once there are two agents.
