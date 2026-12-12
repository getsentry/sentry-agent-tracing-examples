# pydantic-ai: the system prompt is recorded once per past model request, so it repeats and grows through a conversation

**Target repo:** `getsentry/sentry-python`
**Status:** draft (do not file without repo owner approval)
**Kind:** bug
**Versions:** sentry-sdk 3.1.0 (unchanged on `master` and 3.2.0b1), pydantic-ai-slim 2.80.0; checked 2026-12-11

## Problem
On pydantic-ai `chat` spans, `gen_ai.system_instructions` holds the agent's `instructions` once for every model request in the message history, not once. With one tool call per turn, the second model call already shows the prompt twice and the first call of turn two shows it three times. Users reading the span see a system prompt that was never sent, and long chats store the same text many times over. No upstream issue or PR found.

## Steps to reproduce
```python
import asyncio, os, sentry_sdk
from pydantic_ai import Agent
from pydantic_ai.messages import ModelResponse, TextPart, ToolCallPart, ToolReturnPart
from pydantic_ai.models.function import FunctionModel

sentry_sdk.init(dsn=os.environ["SENTRY_DSN"], traces_sample_rate=1.0)

def model(messages, info):
    print("model got:", info.instructions)
    if any(isinstance(p, ToolReturnPart) for p in messages[-1].parts):
        return ModelResponse(parts=[TextPart("done")])
    return ModelResponse(parts=[ToolCallPart("lookup", {"q": "x"})])

agent = Agent(FunctionModel(model), instructions="BE BRIEF.")
agent.tool_plain(lambda q: "found", name="lookup")

async def main():
    with sentry_sdk.start_span(name="turn1"):
        r1 = await agent.run("hi")
    with sentry_sdk.start_span(name="turn2"):
        await agent.run("again", message_history=r1.all_messages())
asyncio.run(main())
```
Example: https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/chat/python-pydantic-ai

## Expected
Each `gen_ai.chat` span records what that request sent: `gen_ai.system_instructions = [{"type": "text", "content": "BE BRIEF."}]`. The model received `"BE BRIEF."` once per call (the script prints it four times, once per call).

## Actual
The four `chat` spans record the text 1, 2, 3 and 4 times:
`[{"type": "text", "content": "BE BRIEF."}, {"type": "text", "content": "BE BRIEF."}, ...]`

## Cause
[`_get_system_instructions` in `pydantic_ai/spans/ai_client.py` L82-97](https://github.com/getsentry/sentry-python/blob/3.1.0/sentry_sdk/integrations/pydantic_ai/spans/ai_client.py#L82-L97) loops over every message and appends `msg.instructions` from each `ModelRequest`. pydantic-ai stores the instructions on every request in the history, but sends only the current request's. A fix: take `instructions` from the last `ModelRequest` only. (`SystemPromptPart`s collected by the same loop are a separate case, not checked here.)

## Workaround
None in the SDK. A `before_send_span` could deduplicate the JSON list, but would also merge prompts that really were repeated.

## Who it affects
Every pydantic-ai agent that uses `instructions` (pydantic-ai's recommended way to set a system prompt) and makes more than one model call per run or per conversation, which is any agent with tools.
