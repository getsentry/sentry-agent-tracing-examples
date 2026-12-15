# Reuse an explicit Pydantic AI conversation ID

> **Proposal** · [getsentry/sentry-python](https://github.com/getsentry/sentry-python).
> The app already supplies this ID. Agree on precedence before changing automatic collection.

---

The app passes `conversation_id="chat-42"` on both turns. The tool reads that ID from `RunContext`, but none of the six AI spans carries `gen_ai.conversation.id`.

Could the integration reuse an explicitly supplied ID for the run and its children? A conversation ID set directly in Sentry should take precedence.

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

Compare the ID printed by the tool with the value printed for each AI span. This checks the emitted attributes independently of how conversations are displayed.

</details>
