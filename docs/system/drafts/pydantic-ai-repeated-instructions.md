# Draft upstream issue: pydantic-ai: system instructions repeat once per message in the history

**Target repo:** `getsentry/sentry-python`
**Status:** draft (do not file without repo owner approval)

## Summary

pydantic-ai stores the agent's `instructions` on every `ModelRequest` in the message history. `_get_system_instructions` (`pydantic_ai/spans/ai_client.py`, sentry-sdk 3.1.0) collects them from every request, so `gen_ai.system_instructions` holds the same text once per past model request. By the second turn of a chat with one tool call it appears three times, and it grows with the conversation.

## Expected behavior

Only the instructions sent with the current request are recorded. pydantic-ai sends the model the latest request's instructions only.
