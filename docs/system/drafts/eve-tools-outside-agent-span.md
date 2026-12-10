# Draft upstream issue: eve tool spans have no `invoke_agent` parent

**Target repo:** `getsentry/sentry-javascript`
**Status:** draft (do not file without repo owner approval)
**Found in:** `examples/channel-bot/js-eve` (`@sentry/node` 11.23.0, eve 1.10.0, `ai` 7.1.4)

## Summary

An eve turn is a loop of model steps. eve runs one AI SDK `streamText` per step and executes the tools itself between steps. The Vercel AI subscriber therefore emits one `gen_ai.invoke_agent` span per model call, each with a single `gen_ai.generate_content` child, and every `gen_ai.execute_tool` span is a sibling of them under the workflow step's `http.server` span:

```text
http.server POST /.well-known/workflow/v1/flow
├─ invoke_agent mealbot
│  └─ generate_content anthropic/claude-sonnet-5
├─ execute_tool find_restaurants
└─ invoke_agent mealbot
   └─ generate_content anthropic/claude-sonnet-5
```

The conventions put tool calls under the agent that made them, and the AI Agents views count one agent run per `invoke_agent`, so one Slack turn shows as two agent runs and its tools as belonging to no agent.

## Expected behavior

The eve integration emits one `gen_ai.invoke_agent` span per eve turn (eve publishes `turn.started` and `turn.settled` to instrumentation providers), and the model-call and tool spans of that turn are its children. The per-step AI SDK `invoke_agent` spans are dropped or become children.
