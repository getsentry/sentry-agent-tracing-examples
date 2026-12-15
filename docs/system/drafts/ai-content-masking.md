# The existing Python span hook can mask message content

> **Drop** · [getsentry/sentry-python](https://github.com/getsentry/sentry-python).
> Keep this as guidance. The existing hook worked without a list of message keys.

---

A `before_send_span` hook replaced a synthetic email address in both prompt and reply by scanning string values under `gen_ai.*`. It covered the legacy fields too.

This narrow example leaves structured values, separate logs and exception text unchecked.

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
import os, re, sentry_sdk
from pydantic_ai import Agent
from pydantic_ai.models.test import TestModel

EMAIL = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+\w")

def mask_ai_content(span, hint):
    for name, value in span["attributes"].items():
        if name.startswith("gen_ai.") and isinstance(value, str):
            span["attributes"][name] = EMAIL.sub("[email]", value)
    if span["name"].startswith("invoke_agent"):
        print(span["attributes"]["gen_ai.request.messages"])
        print(span["attributes"]["gen_ai.response.text"])
    return span

sentry_sdk.init(dsn=os.environ["SENTRY_DSN"], traces_sample_rate=1.0,
                before_send_span=mask_ai_content)
agent = Agent(TestModel(custom_output_text="I wrote to jane@example.com."), name="support")
with sentry_sdk.start_span(name="turn"):
    agent.run_sync("My email is jane@example.com")
sentry_sdk.flush()
```

Compare the output with and without `before_send_span=mask_ai_content`. The example replaces the address with `[email]`. This demonstrates the existing hook.

</details>
