# Mastra spans show input and output in Mastra's own shape, not as a list of messages

**Target repo:** `getsentry/sentry-javascript`
**Status:** draft (do not file without repo owner approval)
**Versions:** `@sentry/node` 11.26.0 with `@mastra/core` 1.89.0. Source unchanged at 11.27.0 (latest) and on `develop`. Checked 2026-12-11.

## Problem
The Mastra integration writes Mastra's span input and output into `gen_ai.input.messages` and `gen_ai.output.messages` as they are. Sentry expects a JSON list of messages with roles, which the OpenAI, Anthropic and Vercel AI integrations write. With Mastra the Conversation view can't find the user's message or the reply's tool calls, and the raw JSON varies from span to span. No existing issue found.

## Steps to reproduce
```ts
import * as Sentry from "@sentry/node";
Sentry.init({ dsn: process.env.SENTRY_DSN, tracesSampleRate: 1 });

import { Agent } from "@mastra/core/agent";
import { Mastra } from "@mastra/core/mastra";
const agent = new Agent({ id: "planner", name: "planner", instructions: "Be brief.", model, tools: { findVenue } }); // findVenue: any createTool()
const mastra = new Mastra({ agents: { agent } });
await mastra.getAgent("agent").generate("Find a venue for 40 guests.");
```
Example in this repo: https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/multi-agent/js-mastra

## Expected
On `invoke_agent` and `chat` spans:
- `gen_ai.input.messages`: `[{"role":"user","parts":[{"type":"text","content":"Find a venue for 40 guests."}]}]`
- `gen_ai.output.messages`: `[{"role":"assistant","parts":[{"type":"tool_call","name":"findVenue",...},{"type":"text","content":"..."}],"finish_reason":"stop"}]`

## Actual
As recorded from this repo's run of the example (2026-12-11):
- `gen_ai.input.messages` on the top `invoke_agent` span: the plain prompt string.
- `gen_ai.input.messages` on a `chat` span: an object, `{"messages":[{"role":"user",...}]}`.
- `gen_ai.output.messages`: `{"text":"...","files":[]}`, with no role and no tool calls.

## Cause
[`addAgentAttributes`](https://github.com/getsentry/sentry-javascript/blob/11.27.0/packages/server-utils/src/ai/mastra/utils.ts#L177) and [`addModelAttributes`](https://github.com/getsentry/sentry-javascript/blob/11.27.0/packages/server-utils/src/ai/mastra/utils.ts#L201) set both attributes to `serialize(span.input)` and `serialize(span.output)`, which only stringifies. Mastra's own observability code (`describeSpanInput` in `@mastra/core` 1.89.0) expects that input to be a string, a list, or an object whose `messages` is a string or a list, so the integration would need to unwrap each form.

## Workaround
None in config. An `onSpanEnd` hook on `mastraIntegration` could rewrite the two attributes, but that means re-implementing the conversion in app code.

## Who it affects
Every `@sentry/node` user with Mastra agents who records inputs and outputs, which the Mastra integration does by default. Every agent run hits it.
