# Mastra tool spans don't say which agent called the tool

**Target repo:** `getsentry/sentry-javascript`
**Status:** draft (do not file without repo owner approval)
**Versions:** `@sentry/node` 11.26.0 with `@mastra/core` 1.89.0. Source unchanged at 11.27.0 (latest) and on `develop`. Checked 2026-12-11.

## Problem
`execute_tool` spans from the Mastra integration have no `gen_ai.agent.name`, although the `invoke_agent` and `chat` spans do. When several agents share a tool, you can't split its calls, errors or latency by agent in Sentry. Related: [#27366](https://github.com/getsentry/sentry-javascript/issues/27366) asks for the same parent walk for classifier spans, and [#27367](https://github.com/getsentry/sentry-javascript/issues/27367) for a check on model spans.

## Steps to reproduce
```ts
import * as Sentry from "@sentry/node";
Sentry.init({ dsn: process.env.SENTRY_DSN, tracesSampleRate: 1 });

import { Agent } from "@mastra/core/agent";
import { Mastra } from "@mastra/core/mastra";
const agent = new Agent({ id: "venue-agent", name: "venue-agent", instructions: "Use findVenue once.", model, tools: { findVenue } });
const mastra = new Mastra({ agents: { agent } });
await mastra.getAgent("agent").generate("Find a venue for 40 guests.");
```
`findVenue` is any `createTool()`. Example in this repo: https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/multi-agent/js-mastra

## Expected
`execute_tool findVenue` carries `gen_ai.agent.name: "venue-agent"`, the name of the nearest `invoke_agent` ancestor.

## Actual
`execute_tool findVenue` has `gen_ai.tool.name: "findVenue"` and no `gen_ai.agent.name`.

## Cause
[`addToolAttributes`](https://github.com/getsentry/sentry-javascript/blob/11.27.0/packages/server-utils/src/ai/mastra/utils.ts#L241) sets only the tool's name, description, arguments and result. A tool span's own entity is the tool, so the agent has to come from the nearest `agent_run` ancestor. The exporter already tracks parent spans (`_spans` and `_resolveParentId()` in [`index.ts`](https://github.com/getsentry/sentry-javascript/blob/11.27.0/packages/server-utils/src/ai/mastra/index.ts)), as #27366 points out.

## Workaround
None found.

## Who it affects
Mastra users with more than one agent, especially when agents share tools. Every tool call hits it; it matters once there are two agents.
