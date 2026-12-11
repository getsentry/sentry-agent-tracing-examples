# Draft upstream issue: Mastra: write messages in the `gen_ai.*.messages` format

**Target repo:** `getsentry/sentry-javascript`
**Status:** draft (do not file without repo owner approval)

## Summary

The Mastra integration serializes Mastra's span input and output unchanged (`addAgentAttributes` and `addModelAttributes` in `server-utils/src/ai/mastra/utils.ts`). What ends up in the attributes:

- `gen_ai.input.messages` on the first agent: a plain string.
- `gen_ai.input.messages` on a chat span: `{"messages":[{"role":"user",...}]}`, an object.
- `gen_ai.output.messages`: `{"text":"...","files":[]}`, with no role, and no tool calls.

The other integrations write a list of messages.

## Reproduction

`pnpm --dir tools/checker check examples/multi-agent/js-mastra`, with `@sentry/node` 11.26.0 and `@mastra/core` 1.89.0.

## Expected behavior

Both attributes hold a JSON list of messages with roles, with tool calls as `tool_call` parts.
