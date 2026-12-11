# One eve turn shows as several agent runs, and its tool calls belong to none of them

**Target repo:** `getsentry/sentry-javascript`
**Status:** draft (do not file without repo owner approval)
**Versions:** `@sentry/node` 11.24.0 (eve code unchanged in 11.27.0), eve 1.10.0, `ai` 7.1.4; checked 2026-12-11

## Problem
eve runs a turn as a loop: one model call, then the tools that call asked for, then the next model call. Sentry records each model call as its own `gen_ai.invoke_agent` span and puts the tool spans beside them, not inside. Sentry's AI Agents pages count one agent run per `invoke_agent` span, so a single reply in Slack shows as two or more agent runs, and its tool calls are not attributed to any agent. No existing issue or PR found.

## Steps to reproduce
An eve agent with one tool, set up with `defineInstrumentation(Sentry.eveInstrumentation({ dsn, tracesSampleRate: 1.0 }))` in `agent/instrumentation/sentry.ts`. Send a message that makes the model call the tool, then open the trace.
Example: https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/channel-bot/js-eve

## Expected
One `gen_ai.invoke_agent` span per eve turn, with the turn's model calls and tool calls as its children:
```text
invoke_agent mealbot
├─ generate_content anthropic/claude-sonnet-5
├─ execute_tool find_restaurants
└─ generate_content anthropic/claude-sonnet-5
```

## Actual
```text
http.server POST /.well-known/workflow/v1/flow
├─ invoke_agent mealbot
│  └─ generate_content anthropic/claude-sonnet-5
├─ execute_tool find_restaurants
└─ invoke_agent mealbot
   └─ generate_content anthropic/claude-sonnet-5
```

## Cause
In eve 1.10.0 (`dist/src/execution/model-port/call/call.js` in the npm package), each model attempt builds a new AI SDK `ToolLoopAgent` with `stopWhen: isStepCount(1)`, and eve then runs the requested tools itself (`executeInlineCalls`). The Vercel AI integration opens an `invoke_agent` span for each of those one-step agent calls. The Sentry eve integration ([packages/server-utils/src/eve.ts](https://github.com/getsentry/sentry-javascript/blob/11.24.0/packages/server-utils/src/eve.ts), [packages/node/src/eve.ts](https://github.com/getsentry/sentry-javascript/blob/11.24.0/packages/node/src/eve.ts)) only sets the conversation id and content flags; it opens no span for the turn.

eve gives instrumentation files `turn.started` and `turn.settled` events, which could bound a turn span. A turn that pauses (for an approval, say) resumes in another HTTP request, so the span would have to cover more than one request.

## Workaround
None.

## Who it affects
Every eve app traced with Sentry whose agent calls a tool, on every such turn.
