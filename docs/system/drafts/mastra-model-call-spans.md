# Draft upstream issue: Mastra: one `gen_ai.chat` span per model call

**Target repo:** `getsentry/sentry-javascript`
**Status:** draft (do not file without repo owner approval)

## Summary

The Mastra integration turns `model_generation` into a `gen_ai.chat` span and drops `model_step` and `model_inference`. But `model_generation` covers an agent's whole loop. An agent that makes two model calls gets one chat span with their summed tokens, the tool it called in between is a child of that chat span, and a subagent's own chat span sits inside its parent agent's chat span. So call latency, time to first token and per-call tokens are wrong or missing, and any sum over time spent in chat spans counts the subagents twice.

## Reproduction

`pnpm --dir tools/checker check examples/multi-agent/js-mastra`, with `@sentry/node` 11.26.0 and `@mastra/core` 1.89.0.

## Expected behavior

One `gen_ai.chat` span per model call, with `execute_tool` spans next to it under `invoke_agent`. Mapping `model_step` or `model_inference` instead of `model_generation` would do it.
