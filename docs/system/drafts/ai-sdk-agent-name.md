# Draft upstream issue: Populate `gen_ai.agent.name` for Vercel AI SDK calls

**Target repo:** `getsentry/sentry-javascript` (or product decision P11)
**Status:** draft (do not file without repo owner approval)
**Related PRD decision:** P11 (`docs/examples-prd.md`)

## Summary

With `@sentry/nextjs` 11.23.0 and `ai` 7.1.1, `streamText({ telemetry: { functionId: "shopping-assistant" } })` sets `gen_ai.function_id: "shopping-assistant"` and names the span `invoke_agent shopping-assistant`, but leaves `gen_ai.agent.name` unset on both `gen_ai.invoke_agent` and child `gen_ai.generate_content` / `gen_ai.execute_tool` spans.

Previously `getsentry/sentry-javascript#20041` was closed as not planned. The `chat/js-ai-sdk` cell leaves this gap visible (`agents-named` and `agent-name-on-children` listed under `expected-failures`) pending product decision P11 on whether `functionId` or a dedicated SDK option should populate `gen_ai.agent.name`.

`ToolLoopAgent` (checked on `@sentry/node` 11.26.0 and `ai` 7.1.4) has the same gap: its `id` reaches no span attribute, so every agent's span is named just `invoke_agent`. The `classifier/js-ai-sdk-decide` cell has two agents that can't be told apart.
