# Draft upstream issue: `piDurableIntegration` sets no `gen_ai.agent.name`

**Target repo:** `getsentry/sentry-javascript`
**Status:** draft (do not file without repo owner approval)
**Found in:** `examples/coding-factory/js-pi-durable`, software factory Step 3b

## Summary

`piDurableIntegration` in `@sentry/cloudflare` 11.23.0 starts each run's `invoke_agent` span with only `sentry.origin`, `gen_ai.operation.name` and `gen_ai.conversation.id` (`build/esm/ai/pi-durable/runs.js`, `startRun`). It sets no `gen_ai.agent.name`, so an app with several agents (the factory's triager, fixer and reviewer) shows every run as the same unnamed agent in Sentry's AI views.

`PiHarness` from `agents/harness/pi` already takes an `agentName` ("as traces record it, `gen_ai.agent.name`"), but only its own OpenTelemetry tracing reads it.

The factory works around it by giving each role its own Durable Object class and adding, per class, a `spanStart` hook that sets the attribute on every `gen_ai.*` span:

```ts
client.on("spanStart", (span) => {
  const op = Sentry.spanToJSON(span).attributes[Sentry.SEMANTIC_ATTRIBUTE_SENTRY_OP];
  if (typeof op === "string" && op.startsWith("gen_ai.")) span.setAttribute("gen_ai.agent.name", role);
});
```

## Ask

Set `gen_ai.agent.name` on `invoke_agent` (and its child spans) from `PiHarness`'s `agentName` when the harness is hosted by `agents/harness/pi`, or take an `agentName` option on `piDurableIntegration`, such as `(info: { runtime, conversationId }) => string | undefined`.
