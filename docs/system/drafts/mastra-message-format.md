# Mastra spans show input and output in Mastra's own shape, not as a list of messages

**Target repo:** `getsentry/sentry-javascript`
**Status:** draft (do not file without repo owner approval)
**Kind:** bug
**Versions:** `@sentry/node` 11.26.0 with `@mastra/core` 1.89.0 and `@mastra/observability` 1.25.1. Source unchanged at 11.27.0 (latest). Checked 2026-12-11.

## Problem
The Mastra integration writes Mastra's span input and output into `gen_ai.input.messages` and `gen_ai.output.messages` as they are. Sentry's conventions define both as a JSON list of messages, each with a `role` and `parts` ([input schema](https://github.com/getsentry/sentry-conventions/blob/main/schemas/gen_ai__input__messages.openapi.json), [output schema](https://github.com/getsentry/sentry-conventions/blob/main/schemas/gen_ai__output__messages.openapi.json), [parts](https://github.com/getsentry/sentry-conventions/blob/main/schemas/shared/gen_ai_parts.openapi.json)). The OpenAI, Anthropic and Vercel AI integrations write that list. With Mastra the Conversation view can't find the user's message or the model's tool calls. No existing issue found.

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
- `gen_ai.input.messages` (agent and chat spans): `[{"role":"user","parts":[{"type":"text","content":"Find a venue for 40 guests."}]}]`
- `gen_ai.output.messages` of a model call that asks for the tool: `[{"role":"assistant","parts":[{"type":"tool_call","name":"findVenue","arguments":{"guests":40}}]}]`
- `gen_ai.output.messages` of the model call that answers, and of `invoke_agent venue-agent`: `[{"role":"assistant","parts":[{"type":"text","content":"Harbour Hall holds 40 guests."}]}]`

The finish reason goes in `gen_ai.response.finish_reasons`, not in the message (output schema). Today the integration exports one `chat` span per agent run, not one per model call, so only the final-answer form applies to it.

## Actual
Recorded from the example app (2026-12-11):
- `gen_ai.input.messages` on the top `invoke_agent` span: the plain prompt string.
- `gen_ai.input.messages` on the `chat` span: an object, `{"messages":[{"role":"user",...}]}`.
- `gen_ai.output.messages`: `{"text":"...","files":[]}`, with no role and no parts.

## Cause
[`addAgentAttributes` and `addModelAttributes`](https://github.com/getsentry/sentry-javascript/blob/11.27.0/packages/server-utils/src/ai/mastra/utils.ts#L177-L235) set both attributes to `serialize(span.input)` and `serialize(span.output)`, which only stringifies. Mastra's own code (`describeSpanInput` in `@mastra/core` 1.89.0) accepts a string, a list, or an object whose `messages` is a string or a list, so the integration needs to unwrap each form and map Mastra's output to `role` and `parts`.

## Workaround
None in config. An `onSpanEnd` hook on `mastraIntegration` could rewrite the two attributes, but that re-implements the conversion in app code.

## Who it affects
Every `@sentry/node` user with Mastra agents. Inputs and outputs are recorded by default, so every agent run hits it.
