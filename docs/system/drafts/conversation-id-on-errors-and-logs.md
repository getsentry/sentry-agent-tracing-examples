# Put the `setConversationId` value on errors and logs, not only on AI spans

**Target repo:** `getsentry/sentry-javascript`
**Status:** draft (do not file without repo owner approval)
**Kind:** feature request
**Versions:** `@sentry/nextjs` 11.24.0 and `@sentry/node` 11.26.0 with `ai` 7.1.4. Source unchanged at 11.27.0 (latest). Checked 2026-12-11.

## Problem
`Sentry.setConversationId(id)` puts `gen_ai.conversation.id` on AI spans only. That is by design: the original request, [#18907](https://github.com/getsentry/sentry-javascript/issues/18907), asked for it "in all spans", and [`conversationIdIntegration`](https://github.com/getsentry/sentry-javascript/blob/11.27.0/packages/core/src/integrations/conversationId.ts#L15-L33) writes it only on spans whose op starts with `gen_ai.`. This asks to extend it. A conversation spans many requests and so many traces; errors and logs link to their own trace, but you can't search all errors or logs of one conversation, and an error doesn't say which conversation it broke.

## Steps to reproduce
Dependencies: `@sentry/node@11.26.0`, `ai@7.1.4`, `@openrouter/ai-sdk-provider@3.1.0`. Run with `node --import ./instrument.mjs app.ts`.
```ts
// instrument.mjs
import * as Sentry from "@sentry/node";
Sentry.init({ dsn: process.env.SENTRY_DSN, tracesSampleRate: 1 });

// app.ts
import * as Sentry from "@sentry/node";
import { generateText } from "ai";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
const model = createOpenRouter({ apiKey: process.env.OPENROUTER_API_KEY })("anthropic/claude-haiku-5.5");

await Sentry.withIsolationScope(async () => {
  Sentry.setConversationId("conv-123");
  await generateText({ model, prompt: "hi" });
  Sentry.logger.info("refund.issued", { orderId: "1042" });
  Sentry.captureException(new Error("refund failed"));
});
await Sentry.flush(2000);
```

## Expected
- `invoke_agent` and `generate_content` spans: `gen_ai.conversation.id: "conv-123"` (as today).
- Error event: `contexts` (or a tag, see below) with `gen_ai.conversation.id: "conv-123"`.
- Log `refund.issued`: attribute `gen_ai.conversation.id: "conv-123"`.

Two things to decide first:
- **Privacy.** Apps sometimes build conversation ids from user or thread ids. Today the id goes only to AI spans, which apps already treat as sensitive and can switch off. Copying it to every error and log spreads it to two more data types, with their own retention and `beforeSend` / `beforeSendLog` paths. The conventions mark the attribute `apply_scrubbing: manual`. An opt-in option, or logs only, would limit that.
- **Indexing.** One value per conversation makes it a very high-cardinality key. As an error tag it is indexed and fills tag-value lists; as an event context it is stored but not searchable. Log attributes are searchable and suit high cardinality better.

## Actual
- Spans: have `gen_ai.conversation.id: "conv-123"`.
- Error event `Error: refund failed`: `trace_id` of the request; no tag, context or extra with the id.
- Log `refund.issued`: `orderId`, `sentry.release`, `sentry.sdk.*`, `sentry.trace.parent_span_id`; no `gen_ai.conversation.id`.

## Cause
The id lives on the scope, but only the span hook above reads it. Neither the event pipeline (`applyScopeDataToEvent`) nor the log pipeline (`_INTERNAL_captureLog`, which copies scope `attributes` onto every log) reads `conversationId`.

## Workaround
```ts
Sentry.setConversationId(id);
Sentry.setTag("gen_ai.conversation.id", id);       // errors (indexed tag)
Sentry.setAttribute("gen_ai.conversation.id", id); // logs: scope attributes go on every log
```
The `setAttribute` line is read from source (`@sentry/core` 11.26.0 `logs/internal.js`), not tried in a run.

## Who it affects
Apps that call `setConversationId` and want to go from a Conversation to its errors and logs. The Python SDK looks the same: `sentry_sdk/scope.py` on `master` stores the id but never adds it to events or logs (read, not run).
