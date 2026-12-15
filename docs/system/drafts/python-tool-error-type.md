# Should failed AI tool spans include the exception type?

> [Discussed across SDKs](https://github.com/getsentry/sentry-javascript/discussions/27457).
> One conventions discussion covers Python, Flue and the Vercel AI SDK. Keep the JavaScript cases as evidence.

---

An OpenAI Agents tool throws `OrderNotFound`. The `get_order` span has error status but no `error.type` to group failures by class. Pydantic AI, Flue and Vercel AI also omit the type.

[OpenAI Agents removed this field](https://github.com/getsentry/sentry-python/issues/5189) for consistency with other integrations. The [manual guidance](https://docs.sentry.io/platforms/python/agent-tracing/manual-instrumentation/) now recommends a stable error code or exception class. Should integrations follow it when the type is available?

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
python -m pip install sentry-sdk==3.1.0 openai-agents==0.27.0
```

Use Python 3.14 in a clean environment. Save as `repro.py` and run `python repro.py`. The scripted model needs no key.

```python
import os, sentry_sdk

def show(span, hint):
    if span["name"].startswith("execute_tool"):
        print(span["name"], span["status"], "error.type =", span["attributes"].get("error.type"))
    return span

sentry_sdk.init(dsn=os.environ["SENTRY_DSN"], traces_sample_rate=1.0, before_send_span=show)

from agents import Agent, Runner, function_tool
from agents.testing import ScriptedModel, assistant_message, function_call

class OrderNotFound(Exception): pass

@function_tool
def get_order(order_id: str) -> str:
    raise OrderNotFound(f"There is no order {order_id}.")

model = ScriptedModel([[function_call("get_order", {"order_id": "9"}, call_id="c1")],
                       [assistant_message("I couldn't find that order.")]])
with sentry_sdk.start_span(name="turn"):
    Runner.run_sync(Agent(name="support", model=model, tools=[get_order]), "Where is order 9?")
sentry_sdk.flush()
```

The hook prints `execute_tool get_order error error.type = None`. For Pydantic AI, install `pydantic-ai-slim==2.80.0` and run this variant. The only type available here is `ToolFailed`.

```python
import os, sentry_sdk
from pydantic_ai import Agent, ToolFailed
from pydantic_ai.models.test import TestModel

def show(span, hint):
    if span["name"].startswith("execute_tool"):
        print(span["name"], span["status"], "error.type =", span["attributes"].get("error.type"))
    return span

sentry_sdk.init(dsn=os.environ["SENTRY_DSN"], traces_sample_rate=1.0, before_send_span=show)
agent = Agent(TestModel(), name="support")

@agent.tool_plain
def get_order(order_id: str) -> dict:
    raise ToolFailed(f"There is no order {order_id}.")

with sentry_sdk.start_span(name="turn"):
    agent.run_sync("Where is order 9?")
sentry_sdk.flush()
```

</details>
