# A Mastra agent gets one chat span for its whole run, not one per model call

**Target repo:** `getsentry/sentry-javascript`
**Status:** draft (do not file without repo owner approval)
**Versions:** `@sentry/node` 11.26.0 with `@mastra/core` 1.89.0. Source unchanged at 11.27.0 (latest) and on `develop`. Checked 2026-12-11.

## Problem
An agent that calls a tool makes at least two model calls, but Sentry shows a single `gen_ai.chat` span that covers both, with their tokens added together. The tool span, and any subagent's spans, sit inside that chat span. So per-call latency, time to first token and per-call tokens are lost, and anything that adds up time spent in chat spans counts subagents twice. No existing issue found.

## Steps to reproduce
```ts
import * as Sentry from "@sentry/node";
Sentry.init({ dsn: process.env.SENTRY_DSN, tracesSampleRate: 1 });

import { Agent } from "@mastra/core/agent";
import { Mastra } from "@mastra/core/mastra";
const venue = new Agent({ id: "venue", name: "venue", instructions: "Use findVenue once.", model, tools: { findVenue } });
const planner = new Agent({ id: "planner", name: "planner", instructions: "Ask the venue agent.", model, agents: { venue } });
const mastra = new Mastra({ agents: { planner } });
await mastra.getAgent("planner").generate("Find a venue for 40 guests.");
```
`findVenue` is any `createTool()`. Example in this repo: https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/multi-agent/js-mastra

## Expected
```
invoke_agent venue
├─ chat <model>            (call 1: asks for findVenue; its own tokens)
├─ execute_tool findVenue
└─ chat <model>            (call 2: writes the answer; its own tokens)
```
The subagent's `invoke_agent` span is a sibling of the planner's chat spans, not inside one.

## Actual
```
invoke_agent venue
└─ chat <model>            (both calls; summed tokens)
   └─ execute_tool findVenue
```
The planner's own `chat` span likewise contains the whole `invoke_agent venue` subtree.

## Cause
[`MODEL_SPAN_TYPES`](https://github.com/getsentry/sentry-javascript/blob/11.27.0/packages/server-utils/src/ai/mastra/constants.ts#L59) maps only Mastra's `model_generation` span to `gen_ai.chat`; `model_step` and `model_inference` are dropped. Mastra nests `model_generation > model_step > model_inference`, and `model_generation` covers the agent's whole loop. Mastra describes `model_step` as "one API call" and `model_inference` as the provider call "excluding processors and tool executions" (`SpanType` in `@mastra/core` 1.89.0). Mapping `model_inference` (or `model_step`) instead would give one chat span per call, with tools beside it. The comment above `MODEL_SPAN_TYPES` says `model_inference` was left out because it repeats the generation; that holds only for a one-call run.

## Workaround
None.

## Who it affects
Every `@sentry/node` user with Mastra agents that use tools or subagents, which is most of them. Every such run hits it.
