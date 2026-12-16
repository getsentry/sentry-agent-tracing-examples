# SDK initialization executes an application’s agents.py

> **Filed** · [getsentry/sentry-python#8519](https://github.com/getsentry/sentry-python/issues/8519) · No replacement yet · [Closed proposal in sentry-python#8521](https://github.com/getsentry/sentry-python/pull/8521)

---

With `openai-agents` absent, `sentry_sdk.init()` imports the application’s `agents.py` while checking for optional integrations. A `KeyError` in that module aborts initialization. If the import succeeds, an agent created there can miss tracing.

Could the SDK check for the `openai-agents` distribution before importing `agents`? The [earlier shadow module fix](https://github.com/getsentry/sentry-python/issues/5129) covers a missing attribute after import. Here the exception happens while the module runs.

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

In a clean Python 3.14 environment without `openai-agents`, put both files in the same folder and run `python main.py`.

`agents.py`

```python
# agents.py (the app's own module)
print("agents.py is running")
from pydantic_ai import Agent
from pydantic_ai.models.test import TestModel
agent = Agent(TestModel(), name="early")
```

`main.py`

```python
# main.py
import os, sys, sentry_sdk
from pydantic_ai import Agent
from pydantic_ai.models.test import TestModel
def show(span, hint):
    print("sent span:", span["name"])
    return span
assert "agents" not in sys.modules
sentry_sdk.init(dsn=os.environ["SENTRY_DSN"], traces_sample_rate=1.0, before_send_span=show)
print("init returned; agents.py already imported:", "agents" in sys.modules)

from agents import agent as early
late = Agent(TestModel(), name="late")
with sentry_sdk.start_span(name="turn"):
    early.run_sync("hi")
    late.run_sync("hi")
sentry_sdk.flush()
```

The first print runs before `init` returns. Only `late` gets an agent span. For the startup failure, replace the contents of `agents.py` with `raise KeyError("settings")` and run again.

</details>
