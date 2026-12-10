# Draft upstream issue: Let `piDurableIntegration` take the conversation id

**Target repo:** `getsentry/sentry-javascript`
**Status:** draft (do not file without repo owner approval)
**Found in:** `examples/coding-factory/js-pi-durable`, software factory Step 2, prototype P1

## Summary

`piDurableIntegration` in `@sentry/cloudflare` 11.23.0 sets `gen_ai.conversation.id` on each run from the `pi.provider` document's `sessionId`, a UUIDv7 that pi-durable creates per conversation, or `<harnessId>:<conversationId>` when there is none. The integration has no option to choose the id.

An app whose conversation is something else, such as the factory's ticket key (`SKILL-STUDIO-API-2`), has to write that key into the `pi.provider` document itself from `HarnessOptions.conversationCreated`:

```ts
conversationCreated: async (tx, conversation) => {
  const provider = await tx.doc(ProviderDoc, conversation.id);
  provider.sessionId = ticketKey;
},
```

That works (every run of the ticket's agent shares one Sentry Conversation), but it also changes the session id pi-ai sends to the model provider, and it relies on an internal document.

## Ask

A `conversationId` option on `piDurableIntegration`, such as `(info: { runtime, conversationId }) => string | undefined`, matching the `conversationId` option of `agents/observability/pi`'s tracing.
