# Pydantic AI repeats system instructions from previous requests

> **Filed** · [getsentry/sentry-python#8520](https://github.com/getsentry/sentry-python/issues/8520) · [Maintainer’s fix](https://github.com/getsentry/sentry-python/pull/8535) · [Earlier proposal, closed](https://github.com/getsentry/sentry-python/pull/8522)

---

The model receives `BE BRIEF.` once per request. Across two turns with one tool call each, the four chat spans contain 1, 2, 3 and 4 copies in `gen_ai.system_instructions`.

Record the instructions effective for the current request once. Replaying message history should leave that field unchanged.

<details>
<summary>Reproduce locally</summary>

Start [Sentry Local](https://cli.sentry.dev/commands/local/) in one terminal. Use a free port.

```sh
sentry local serve --host 127.0.0.1 --port 8969 --format json --attributes
```

In a second terminal, use a local DSN so the SDK sends only to this receiver.

```sh
unset SENTRY_SPOTLIGHT
export SENTRY_DSN=http://public@127.0.0.1:8969/1
python -m pip install sentry-sdk==3.1.0 pydantic-ai-slim==2.80.0
```

In a clean Python 3.14 environment, save the following as `repro.py` and run `python repro.py`.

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
sentry_sdk.flush()
```

Compare the four lines printed by the model with `gen_ai.system_instructions` on the four chat spans.

</details>
