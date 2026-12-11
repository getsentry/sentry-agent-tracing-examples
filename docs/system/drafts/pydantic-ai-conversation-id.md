# Draft upstream issue: Read pydantic-ai's conversation id

**Target repo:** `getsentry/sentry-python`
**Status:** draft (do not file without repo owner approval)

## Summary

pydantic-ai has its own conversation id: `agent.run(..., conversation_id="chat-42")` (or one it generates and keeps in the message history), available to hooks as `ctx.conversation_id`. The Sentry integration (sentry-sdk 3.1.0, `sentry_sdk/integrations/pydantic_ai/`) never reads it, so `gen_ai.*` spans carry no `gen_ai.conversation.id` and turns do not group in Explore → Conversations.

## Workaround required today

```python
sentry_sdk.ai.set_conversation_id(chat_id)
result = await agent.run(message, conversation_id=chat_id)
```

## Expected behavior

The integration sets `gen_ai.conversation.id` from the run's `conversation_id` on its `invoke_agent`, `chat` and `execute_tool` spans, unless the app set one itself.
