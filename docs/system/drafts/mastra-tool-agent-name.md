# Draft upstream issue: Mastra: set `gen_ai.agent.name` on tool spans

**Target repo:** `getsentry/sentry-javascript`
**Status:** draft (do not file without repo owner approval)

## Summary

`execute_tool` spans from the Mastra integration carry no `gen_ai.agent.name`, although the agent and chat spans do. A tool that several agents share can't be grouped by the agent that called it.

## Reproduction

`pnpm --dir tools/checker check examples/multi-agent/js-mastra`, with `@sentry/node` 11.26.0 and `@mastra/core` 1.89.0.

## Expected behavior

Every `execute_tool` span carries the name of the agent that called the tool.
