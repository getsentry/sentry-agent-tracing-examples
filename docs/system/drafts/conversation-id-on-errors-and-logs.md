# Draft upstream issue: Propagate `gen_ai.conversation.id` onto errors and logs

**Target repo:** `getsentry/sentry-javascript` (and `getsentry/sentry-python`)
**Status:** draft (do not file without repo owner approval)
**Related PRD decision:** P3 (`docs/examples-prd.md`)

## Summary

`Sentry.setConversationId(id)` only attaches `gen_ai.conversation.id` to `gen_ai.*` spans via a `spanStart` hook (`@sentry/nextjs` 11.23.0). Errors captured during the same isolation scope and `Sentry.logger.*` records emitted inside agent turns do not carry `gen_ai.conversation.id`.

## Workaround required today

Apps must duplicate the id onto the isolation scope tag for errors and onto every `Sentry.logger.*` call manually:

```ts
Sentry.setConversationId(id);
Sentry.getIsolationScope().setTag("gen_ai.conversation.id", id);
Sentry.logger.info("commerce.refund.issued", {
  "gen_ai.conversation.id": conversationId,
});
```

## Expected behavior

Once `Sentry.setConversationId(id)` is active on a scope, errors and structured logs emitted on that scope carry `gen_ai.conversation.id` automatically (as tag on error events and attribute on logs).
