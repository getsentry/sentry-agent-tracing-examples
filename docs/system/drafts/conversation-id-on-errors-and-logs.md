# Errors and logs from an agent turn don't carry the conversation id set with `setConversationId`

**Target repo:** `getsentry/sentry-javascript`
**Status:** draft (do not file without repo owner approval)
**Versions:** `@sentry/nextjs` 11.24.0 and `@sentry/node` 11.26.0. Source unchanged at 11.27.0 (latest). Checked 2026-12-11.

## Problem
`Sentry.setConversationId(id)` puts `gen_ai.conversation.id` on AI spans only. An error captured in the same request, and a `Sentry.logger.*` record written inside a tool, don't carry it. So from a Conversation you can't search for its errors or logs, and from an error you can't tell which conversation it broke. No existing issue found; the original API issue ([#18907](https://github.com/getsentry/sentry-javascript/issues/18907)) only asked for spans.

## Steps to reproduce
```ts
import * as Sentry from "@sentry/node";
Sentry.init({ dsn: process.env.SENTRY_DSN, tracesSampleRate: 1 });

Sentry.withIsolationScope(async () => {
  Sentry.setConversationId("conv-123");
  await generateText({ model, prompt: "hi" }); // any AI integration
  Sentry.logger.info("refund.issued", { orderId: "1042" });
  Sentry.captureException(new Error("refund failed"));
});
```
Example in this repo: https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/chat/js-ai-sdk

## Expected
The error event has a `gen_ai.conversation.id: conv-123` tag (or context), and the log has a `gen_ai.conversation.id: conv-123` attribute, like the AI spans.

## Actual
Only the `gen_ai.*` spans have `gen_ai.conversation.id`. The error event and the log record have no conversation id.

## Cause
The id is stored on the scope, but the only reader is [`conversationIdIntegration`](https://github.com/getsentry/sentry-javascript/blob/11.27.0/packages/core/src/integrations/conversationId.ts#L15), a `spanStart` hook that writes it on spans whose op starts with `gen_ai.`. Neither the event pipeline (`applyScopeDataToEvent`) nor the log pipeline (`_INTERNAL_captureLog`, which adds scope attributes) reads `conversationId`.

## Workaround
```ts
Sentry.setConversationId(id);
Sentry.setTag("gen_ai.conversation.id", id);       // errors
Sentry.setAttribute("gen_ai.conversation.id", id); // logs (scope attributes go on every log)
```
The example repo passes the id on each `Sentry.logger.*` call instead; the `setAttribute` line is read from source, not tried in a run.

## Who it affects
Every app that calls `setConversationId`, which is the documented way to group agent turns into a Conversation. Any agent turn that fails or logs hits this. The Python SDK looks the same: `sentry_sdk/scope.py` on `master` stores the id but never adds it to events or logs (read only, not run).
