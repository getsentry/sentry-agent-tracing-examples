# Mention both sets of message fields in the Python migration notes

> **Comment posted** · [getsentry/sentry-python#8426](https://github.com/getsentry/sentry-python/issues/8426#issuecomment-7718324642)

---

One migration detail for `before_send_span` users. Removing only `gen_ai.input.messages` and `gen_ai.output.messages` left a synthetic email in outgoing data from Pydantic AI, OpenAI Agents and OpenAI. The legacy keys were `gen_ai.request.messages` and `gen_ai.response.text`.

Removing both sets cleared the test address in all three cases. Could we add this warning to the migration notes?

> If you filter AI messages in `before_send_span`, cover both the legacy and current keys until all deployed SDKs have migrated.

<details>
<summary>Minimal Pydantic AI reproduction</summary>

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
import os, sentry_sdk
from pydantic_ai import Agent
from pydantic_ai.models.test import TestModel

def drop_content(span, hint):
    for name in ("gen_ai.input.messages", "gen_ai.output.messages"):
        span["attributes"].pop(name, None)
    print(span["name"], sorted(k for k in span["attributes"] if "messages" in k or "text" in k))
    return span

sentry_sdk.init(dsn=os.environ["SENTRY_DSN"], traces_sample_rate=1.0,
                before_send_span=drop_content)
with sentry_sdk.start_span(name="turn"):
    Agent(TestModel(), name="a").run_sync("My email is jane@example.com")
sentry_sdk.flush()
```

The hook prints the keys that remain. Repeat with this loop in the hook. Check only the seeded address in this fixture. Other content can appear in tool arguments or separate signals.

```python
for name in ("gen_ai.input.messages", "gen_ai.request.messages",
             "gen_ai.output.messages", "gen_ai.response.text"):
    span["attributes"].pop(name, None)
```

To inspect fields missing from the terminal summary, copy `envelope_id` from a JSON line into `id`.

```sh
id=REPLACE_WITH_ENVELOPE_ID
curl -fsS "http://127.0.0.1:8969/envelope/$id"
```

</details>
