# Draft upstream issue: `Sentry.eveInstrumentation()` records Slack DMs and private channels

**Target repo:** `getsentry/sentry-javascript`
**Status:** draft (do not file without repo owner approval)
**Found in:** `examples/channel-bot/js-eve` (`@sentry/node` 11.23.0, eve 1.10.0, `ai` 7.1.4), PRD backlog B25

## Summary

eve decides per conversation whether prompts and replies may be recorded. Its default `tracePolicy` records content only for `public` audiences (a public Slack channel) and records metadata only for `private` ones (DMs, private channels).

`Sentry.eveInstrumentation()` replaces that policy with `eveTracePolicy` (`packages/server-utils/src/eve.ts`), which always returns `{ emit: true, recordInputs: true, recordOutputs: true }`. Together with `eveIntegration()`, which tells the Vercel AI subscriber to ignore the per-call `recordInputs`/`recordOutputs` flags eve sets, the one-line setup the docs show records the full text of every Slack DM.

## Reproduce

1. `defineInstrumentation(Sentry.eveInstrumentation({ dsn, tracesSampleRate: 1.0 }))` in `agent/instrumentation/sentry.ts`, with eve's `slackChannel()`.
2. DM the bot. The `gen_ai.invoke_agent` and `gen_ai.generate_content` spans carry `gen_ai.input.messages` with the DM text.

## Second path: the webhook body

Even with content off, the DM text still reaches Sentry: `@sentry/node` 11.23.0 records incoming request bodies on `http.server` spans by default, and Slack's event callback to `/eve/v1/slack` carries the message text (`http.request.body.data`). The cell has to set `dataCollection: { httpBodies: [] }`, which turns bodies off for every route.

## Expected behavior

- `eveInstrumentation()` keeps eve's audience rule by default: no `tracePolicy` of its own, or one that defers to eve's (`true`), and Sentry's `dataCollection.genAI` only narrows it further.
- The eve integration does not record the request body of eve channel webhooks whose audience is not `public`, or the docs say to turn `httpBodies` off for Slack bots.

## Workaround used

```ts
export default defineInstrumentation({
  ...Sentry.eveInstrumentation({ dsn, tracesSampleRate: 1.0, dataCollection: { httpBodies: [] } }),
  tracePolicy: ({ audience }) => ({
    emit: true,
    recordInputs: audience === "public",
    recordOutputs: audience === "public",
  }),
});
```
