# pydantic-ai: record the `conversation_id` the app passes to pydantic-ai as `gen_ai.conversation.id`

**Target repo:** `getsentry/sentry-python`
**Status:** draft (do not file without repo owner approval)
**Kind:** feature request
**Versions:** sentry-sdk 3.1.0 (unchanged on `master` and 3.2.0b1), pydantic-ai-slim 2.80.0; checked 2026-12-11

## Problem
pydantic-ai has its own conversation id: `agent.run(..., conversation_id="chat-42")`, available to tools and hooks as `ctx.conversation_id`. The Sentry pydantic-ai integration never reads it, so its spans carry no `gen_ai.conversation.id`, and the turns of one chat have nothing in common on their spans. The app has to call `sentry_sdk.ai.set_conversation_id()` with the same value as well. No upstream issue or PR found.

## Steps to reproduce
Runs offline with pydantic-ai's test model, which also calls the tool:
```python
import asyncio, os, sentry_sdk
from pydantic_ai import Agent, RunContext
from pydantic_ai.models.test import TestModel

def show(span, hint):
    print(span["name"], "->", span["attributes"].get("gen_ai.conversation.id"))
    return span

sentry_sdk.init(dsn=os.environ["SENTRY_DSN"], traces_sample_rate=1.0, before_send_span=show)
agent = Agent(TestModel(), name="support")

@agent.tool
def get_order(ctx: RunContext, order_id: str) -> str:
    print("tool sees conversation_id:", ctx.conversation_id)
    return "shipped"

async def main():
    with sentry_sdk.start_span(name="turn 1"):
        r1 = await agent.run("Where is my order?", conversation_id="chat-42")
    with sentry_sdk.start_span(name="turn 2"):
        await agent.run("Thanks", message_history=r1.all_messages(), conversation_id="chat-42")

asyncio.run(main())
sentry_sdk.flush()
```

## Expected
The `invoke_agent`, `chat` and `execute_tool` spans of both turns carry `gen_ai.conversation.id = "chat-42"`. A value the app set with `set_conversation_id()` still wins.

## Actual
The tool prints `tool sees conversation_id: chat-42`, but every span prints `-> None`: `chat test`, `execute_tool get_order`, `invoke_agent support` in turn 1, and `chat test`, `invoke_agent support` in turn 2. (How Sentry's UI groups these was not checked; this report is only about the attribute.)

## Cause
The hooks in [`pydantic_ai/__init__.py`](https://github.com/getsentry/sentry-python/blob/3.1.0/sentry_sdk/integrations/pydantic_ai/__init__.py) (`on_model_request`, `sentry_wrap_tool_execute`, `sentry_wrap_run`) receive `ctx: RunContext`, which has `conversation_id` in pydantic-ai 2.80.0, but nothing in `sentry_sdk/integrations/pydantic_ai/` reads it. The OpenAI integration already maps the library's own `conversation` argument to `gen_ai.conversation.id` ([`openai.py` L377-385](https://github.com/getsentry/sentry-python/blob/3.1.0/sentry_sdk/integrations/openai.py#L377-L385)).

## Workaround
Set it on the scope as well, before each run (checked: all five AI spans then carry `chat-42`):
```python
sentry_sdk.ai.set_conversation_id(chat_id)
result = await agent.run(message, message_history=history, conversation_id=chat_id)
```

## Who it affects
pydantic-ai apps with multi-turn chats that already pass `conversation_id` to pydantic-ai and expect Sentry to pick it up.
