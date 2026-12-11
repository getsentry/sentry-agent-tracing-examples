# Draft upstream issue: A failed AI turn loses its prompt and, in a new chat, its conversation

**Target repo:** `getsentry/sentry-laravel`
**Status:** draft (do not file without repo owner approval)

## Summary

When the model API returns an error during a `laravel/ai` agent run (sentry-laravel 4.31.0, laravel/ai 1.6.0):

- The failed `gen_ai.chat` span has no `gen_ai.input.messages`. `AiIntegration` fills it in `enrichChatSpansWithStepData()`, which runs only when the agent succeeds. The agent span does have the prompt.
- If it is the first message of a chat that `laravel/ai` was asked to start (`continueOrStart(null, as: $user)`), no span has `gen_ai.conversation.id`. The turn does not appear in Explore → Conversations.

## Workaround required today

None for the prompt. For the conversation, create it before the first message (`ConversationStore::storeConversation()`) and continue it.

## Expected behavior

The chat span gets its input when the request is sent. The failed turn carries the id that `laravel/ai` generated for it.
