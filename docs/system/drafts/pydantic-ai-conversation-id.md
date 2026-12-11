# pydantic-ai: turns of one chat don't group into a Sentry conversation, although the app passes `conversation_id` to pydantic-ai

**Target repo:** `getsentry/sentry-python`
**Status:** draft (do not file without repo owner approval)
**Versions:** sentry-sdk 3.1.0 (unchanged on `master` and 3.2.0b1), pydantic-ai-slim 2.80.0; checked 2026-12-11

## Problem
pydantic-ai has its own conversation id: `agent.run(..., conversation_id="chat-42")`, or one it takes from the message history or generates, available to hooks as `ctx.conversation_id`. The Sentry pydantic-ai integration never reads it, so its spans carry no `gen_ai.conversation.id`. In Sentry's Conversations view, each turn of a chat shows up alone, unless the app also calls `sentry_sdk.ai.set_conversation_id()` with the same value. No upstream issue or PR found.

## Steps to reproduce
```python
import sentry_sdk
from pydantic_ai import Agent

sentry_sdk.init(dsn="...", traces_sample_rate=1.0)
agent = Agent("openai:gpt-4o-mini", name="support")

async def turn(chat_id, message, history):
    with sentry_sdk.start_span(name="turn"):
        return await agent.run(message, message_history=history, conversation_id=chat_id)
```
Run two turns with the same `chat_id` and look at the `gen_ai.*` spans.
Example: https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/chat/python-pydantic-ai

## Expected
`gen_ai.invoke_agent`, `gen_ai.chat` and `gen_ai.execute_tool` spans carry `gen_ai.conversation.id = "chat-42"`, so both turns appear as one conversation. A value the app set with `set_conversation_id()` still wins.

## Actual
No span from the integration has `gen_ai.conversation.id`. Each turn is its own trace with nothing linking them.

## Cause
The hooks in [`pydantic_ai/__init__.py`](https://github.com/getsentry/sentry-python/blob/3.1.0/sentry_sdk/integrations/pydantic_ai/__init__.py) (`on_model_request`, `sentry_wrap_tool_execute`, `sentry_wrap_run`) receive `ctx: RunContext`, which has `conversation_id` in pydantic-ai 2.80.0 (`pydantic_ai/_run_context.py`), but nothing in `sentry_sdk/integrations/pydantic_ai/` reads it. The OpenAI integration already maps the library's own `conversation` argument to `gen_ai.conversation.id` ([`openai.py` L377-385](https://github.com/getsentry/sentry-python/blob/3.1.0/sentry_sdk/integrations/openai.py#L377-L385)).

## Workaround
Set it on the scope as well, before each run:
```python
sentry_sdk.ai.set_conversation_id(chat_id)
result = await agent.run(message, message_history=history, conversation_id=chat_id)
```

## Who it affects
Every pydantic-ai app with multi-turn chats, which is the main use of `conversation_id` and `message_history`. Without the workaround, the Conversations view is empty or one turn per row for them.
