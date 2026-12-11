# `Sentry.eveInstrumentation()` records the text of Slack DMs and private channels that eve would leave out

**Target repo:** `getsentry/sentry-javascript`
**Status:** draft (do not file without repo owner approval)
**Versions:** `@sentry/node` 11.24.0 (code unchanged in 11.27.0), eve 1.10.0, `ai` 7.1.4; checked 2026-12-11

## Problem
eve decides, per conversation, whether prompts and replies may be recorded. In preview and production its default records content only when the audience is `public` (a public Slack channel) and metadata only for `private` or `unknown` (DMs, private channels). The setup in the [Sentry eve guide](https://docs.sentry.io/platforms/javascript/guides/eve/) replaces that rule with one that records everything, so the full text of every DM reaches Sentry. The guide says content is sent by default, but not that eve's per-audience rule stops applying, and `dataCollection.genAI` can only turn content off everywhere. No existing issue or PR found.

## Steps to reproduce
```ts
// agent/instrumentation/sentry.ts, in an eve app with slackChannel()
import * as Sentry from "@sentry/node";
import { defineInstrumentation } from "eve/instrumentation";
export default defineInstrumentation(
  Sentry.eveInstrumentation({ dsn: process.env.SENTRY_DSN, tracesSampleRate: 1.0 }),
);
```
Run in production mode (`eve build && eve start`), DM the bot, open the trace.
Example: https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/channel-bot/js-eve

## Expected
In a DM, the `gen_ai.invoke_agent` and `gen_ai.generate_content` spans keep their timings, model and token counts but have no `gen_ai.input.messages` or `gen_ai.output.messages`. In a public channel they have both. `dataCollection.genAI` can narrow this further, never widen it.

## Actual
The DM spans carry `gen_ai.input.messages` with the DM text and `gen_ai.output.messages` with the reply. Separately, the `http.server` span of Slack's webhook (`POST /eve/v1/slack`) carries the DM text in its request body, because `dataCollection.httpBodies` collects incoming request bodies by default.

## Cause
`eveInstrumentation()` sets `tracePolicy: eveTracePolicy` ([packages/node/src/eve.ts#L68](https://github.com/getsentry/sentry-javascript/blob/11.24.0/packages/node/src/eve.ts#L68)). `eveTracePolicy()` always returns `{ emit: true, recordInputs: true, recordOutputs: true }` ([packages/server-utils/src/eve.ts#L85-L87](https://github.com/getsentry/sentry-javascript/blob/11.24.0/packages/server-utils/src/eve.ts#L85-L87)). eve's docs (`docs/observability/instrumentation.mdx` in the eve 1.10.0 package) say a model call includes content when any instrumentation file's `tracePolicy` allows it, so every AI SDK call gets content. Bodies: the default `httpBodies` lists `incomingRequest` ([resolveDataCollectionOptions.ts#L12](https://github.com/getsentry/sentry-javascript/blob/11.24.0/packages/core/src/utils/data-collection/resolveDataCollectionOptions.ts#L12)).

## Workaround
```ts
export default defineInstrumentation({
  ...Sentry.eveInstrumentation({
    dsn: process.env.SENTRY_DSN,
    tracesSampleRate: 1.0,
    dataCollection: { httpBodies: [] }, // turns bodies off for every route
  }),
  tracePolicy: ({ audience }) => ({
    emit: true,
    recordInputs: audience === "public",
    recordOutputs: audience === "public",
  }),
});
```
A model call a tool makes itself (its own `generateText`) gets no flags from eve, so it also needs `telemetry: { recordInputs, recordOutputs }` set from `ctx.conversation?.audience`.

## Who it affects
Every eve app set up the way the Sentry guide shows, on any channel with DMs or private conversations (Slack, Teams, Discord and others), on every message.
