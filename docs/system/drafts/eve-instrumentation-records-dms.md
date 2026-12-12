# `Sentry.eveInstrumentation()` turns on prompt recording for private conversations, for every AI telemetry tool in the app

**Target repo:** `getsentry/sentry-javascript`
**Status:** draft (do not file without repo owner approval)
**Kind:** feature request
**Versions:** `@sentry/node` 11.24.0 (code unchanged in 11.27.0), eve 1.10.0, `ai` 7.1.4; checked 2026-12-11

## Problem
eve decides, per conversation, whether model prompts and replies are recorded. In preview and production its default records them only when the audience is `public` (a public Slack channel), and records metadata only for `private` or `unknown` (DMs, private channels). The setup in the [Sentry eve guide](https://docs.sentry.io/platforms/javascript/guides/eve/) replaces that rule with one that records everything, so the text of every DM and its reply reaches Sentry.

This is a deliberate choice. PR [#26150](https://github.com/getsentry/sentry-javascript/pull/26150) made the policy always ask for content, so that Sentry keeps usage and tool errors (the `ai` package strips them when recording is off), and says: "the AI SDK flags apply to every AI SDK telemetry integration in the process, so Sentry's policy turns content on for all of them, including for private conversations." That trade-off is not visible to users: the guide says content is sent by default, but not that eve's per-audience rule stops applying, or that other telemetry tools in the app start getting content too. `dataCollection.genAI` can only turn content off for every audience.

Request: a safer default (keep eve's per-audience rule for content, and get usage and tool errors another way), or at least an explicit warning in the eve guide and in the JSDoc of `eveInstrumentation()`. No existing issue found.

## Steps to reproduce
```ts
// agent/instrumentation/sentry.ts, in an eve app with slackChannel()
import * as Sentry from "@sentry/node";
import { defineInstrumentation } from "eve/instrumentation";
export default defineInstrumentation(
  Sentry.eveInstrumentation({ dsn: process.env.SENTRY_DSN, tracesSampleRate: 1.0 }),
);
```
Run in production mode (`eve build && eve start`), DM the bot, open the trace. The [example app](https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/channel-bot/js-eve) already overrides the policy as in the workaround below; replace its `agent/instrumentation/sentry.ts` with the file above to see the default.

## Expected
In a DM, the `invoke_agent` and `generate_content` spans have no `gen_ai.input.messages` or `gen_ai.output.messages`, as eve's own per-audience rule would give. In a public channel they have both.

The improvement asked for is to also keep timings, model and token counts in the DM case. Under eve's default alone that doesn't happen: the `ai` package drops usage when recording is off, which is why #26150 turned recording on. So this needs usage to reach Sentry some other way, not just a revert.

## Actual
The DM spans carry `gen_ai.input.messages` with the DM text and `gen_ai.output.messages` with the reply.

## Cause
`eveInstrumentation()` sets `tracePolicy: eveTracePolicy` ([node/src/eve.ts#L68](https://github.com/getsentry/sentry-javascript/blob/11.24.0/packages/node/src/eve.ts#L68)), which always returns `{ emit: true, recordInputs: true, recordOutputs: true }` ([server-utils/src/eve.ts#L85-L87](https://github.com/getsentry/sentry-javascript/blob/11.24.0/packages/server-utils/src/eve.ts#L85-L87)). eve's docs (`docs/observability/instrumentation.mdx` in eve 1.10.0) say a model call includes content "when the process-wide `otel(...)` policy or any file's `tracePolicy` allows them", and that every AI SDK telemetry integration in the process then receives it.

## Workaround
Override the policy and turn off request bodies:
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
This does not guarantee privacy. If another instrumentation file or an `otel(...)` policy asks for content, eve turns it on for the call and Sentry records it anyway. A model call a tool makes itself (its own `generateText`) gets no flags from eve, so it needs `telemetry: { recordInputs, recordOutputs }` set from `ctx.conversation?.audience`. Only `dataCollection: { genAI: { inputs: false, outputs: false } }` is certain, and it drops content in public channels too. The workaround also turns off request bodies because the `http.server` span of Slack's webhook (`POST /eve/v1/slack`) otherwise carries the DM text: `dataCollection.httpBodies` collects incoming bodies by default ([resolveDataCollectionOptions.ts#L12](https://github.com/getsentry/sentry-javascript/blob/11.24.0/packages/core/src/utils/data-collection/resolveDataCollectionOptions.ts#L12)). That is ordinary HTTP body capture, separate from eve's policy, but the eve guide could mention it for chat channels.

## Who it affects
Every eve app set up the way the Sentry guide shows, on any channel with DMs or private conversations (Slack, Teams, Discord and others), on every message.
