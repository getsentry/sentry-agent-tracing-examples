# Draft upstream issue: stripped tool results are recorded as `"{}"` under eve

**Target repo:** `getsentry/sentry-javascript`
**Status:** draft (do not file without repo owner approval)
**Found in:** `examples/channel-bot/js-eve` (`@sentry/node` 11.23.0, eve 1.10.0, `ai` 7.1.4)

## Summary

When eve's trace policy turns content off for a conversation (a Slack DM), eve sets `recordOutputs: false` on the AI SDK call and `ai` strips the tool output before publishing it. `eveIntegration()` makes the Vercel AI subscriber ignore the per-call flag (`resolveRecording` with `eveMode`), so `enrichSpanOnEnd` still writes `gen_ai.tool.call.result` with the stripped value: `"{}"`.

No real content leaks, but the span says it recorded a tool result where the audience turned content off, and a reader can't tell an empty result from a withheld one.

## Expected behavior

When the result the channel publishes is the stripped placeholder (the same test `isStrippedInput` applies to inputs), the subscriber sets no `gen_ai.tool.call.result`, as it already does for `gen_ai.tool.call.arguments` and the message attributes.
