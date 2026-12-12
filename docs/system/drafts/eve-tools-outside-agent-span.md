# eve: one span per turn, so a turn's model calls and tool calls belong to one agent run

**Target repo:** `getsentry/sentry-javascript`
**Status:** draft (do not file without repo owner approval)
**Kind:** feature request
**Versions:** `@sentry/node` 11.24.0 (eve code unchanged in 11.27.0), eve 1.10.0, `ai` 7.1.4; checked 2026-12-11

## Problem
eve runs a turn (one user message and the agent's reply) as a loop: one model call, then the tools that call asked for, then the next model call. Sentry records each model call as its own `invoke_agent` span and puts the tool spans beside them, not inside. Sentry's AI Agents pages count one agent run per `invoke_agent` span, so one reply shows as two or more agent runs, and its tool calls belong to none of them. No existing issue or PR found.

## Steps to reproduce
An eve app with Sentry set up as the [Sentry eve guide](https://docs.sentry.io/platforms/javascript/guides/eve/) shows, `defineInstrumentation(Sentry.eveInstrumentation({ dsn, tracesSampleRate: 1.0 }))` in `agent/instrumentation/sentry.ts`, and one tool:
```ts
// agent/tools/get_weather.ts
import { defineTool } from "eve/tools";
import { z } from "zod";

export default defineTool({
  description: "Get the current weather for a city.",
  inputSchema: z.object({ city: z.string() }),
  async execute({ city }) {
    return { city, forecast: "sunny, 21°C" };
  },
});
```
Run `eve dev`, send `What's the weather in Paris? Use the get_weather tool.`, and open the trace. This is an ordinary turn: nothing pauses it.
Example: https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/channel-bot/js-eve (its `find_restaurants` turns show the same shape).

## Expected
One `invoke_agent` span per turn, with the turn's model calls and tool calls as its children:
```text
invoke_agent <agent>
├─ generate_content <model>
├─ execute_tool get_weather
└─ generate_content <model>
```
eve gives instrumentation files `turn.started` and `turn.settled` events (`docs/observability/instrumentation.mdx` in the eve package), which could bound such a turn span; the per-call agent spans would then become its children or be dropped. A turn that pauses (for an approval, say) resumes in another HTTP request, so the turn span would need to cover more than one request, or be split per request.

## Actual
Captured from the example app on a turn where the model called `find_restaurants` once (other spans trimmed):
```text
http.server POST /.well-known/workflow/v1/flow
├─ invoke_agent mealbot
│  └─ generate_content anthropic/claude-sonnet-5
├─ execute_tool find_restaurants
└─ invoke_agent mealbot
   └─ generate_content anthropic/claude-sonnet-5
```

## Cause
This follows from how eve calls the AI SDK. Its model caller builds a new AI SDK `ToolLoopAgent` for every model call, with `stopWhen: isStepCount(1)`, and runs the requested tools itself afterwards with `executeInlineCalls` ([call.js in eve 1.10.0](https://unpkg.com/eve@1.10.0/dist/src/execution/model-port/call/call.js)). So each model call really is a one-step agent run, and the Vercel AI integration records it as one. Sentry's eve integration ([server-utils/src/eve.ts](https://github.com/getsentry/sentry-javascript/blob/11.24.0/packages/server-utils/src/eve.ts), [node/src/eve.ts](https://github.com/getsentry/sentry-javascript/blob/11.24.0/packages/node/src/eve.ts)) sets the conversation id and content flags and observes those calls, but opens no span for the turn.

## Workaround
None.

## Who it affects
Every eve app traced with Sentry whose agent calls a tool, on every such turn.
