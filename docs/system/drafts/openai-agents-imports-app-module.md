# `sentry_sdk.init()` imports and runs an app's own `agents.py`, even when `openai-agents` is not installed

**Target repo:** `getsentry/sentry-python`
**Status:** draft (do not file without repo owner approval)
**Kind:** bug
**Versions:** sentry-sdk 3.1.0 (also unchanged on `master` and 3.2.0b1), pydantic-ai-slim 2.80.0, Python 3.14; checked 2026-12-11

## Problem
The auto-enabled OpenAI Agents integration checks for its library with a bare `import agents`. In an app with its own top-level `agents.py` or `agents/` package (a common name in agent apps), that import runs the app's module in the middle of `sentry_sdk.init()`. If the module raises, `init()` crashes. If it builds a pydantic-ai `Agent`, that agent is built before the pydantic-ai integration patches `Agent.__init__`, so it gets no `invoke_agent`, `chat` or `execute_tool` spans, with no error or log.
Related but different: [#5140](https://github.com/getsentry/sentry-python/issues/5140) / [PR #5150](https://github.com/getsentry/sentry-python/pull/5150) fixed the integration enabling itself on a shadowing module (it now ends in `DidNotEnable`). That fix runs after the bare `import agents` has already executed the module, so it doesn't cover this.

## Steps to reproduce
No `openai-agents` installed; `pydantic-ai-slim` and `sentry-sdk` installed. Two files in one folder:
```python
# agents.py (the app's own module)
print("agents.py is running")
from pydantic_ai import Agent
from pydantic_ai.models.test import TestModel
agent = Agent(TestModel(), name="early")
```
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
Run `python main.py`. For the crash, replace `agents.py` with `import os; KEY = os.environ["SOME_KEY_SET_LATER"]`.

## Expected
`sentry_sdk.init()` does not import or run app modules: `agents.py already imported: False`. The OpenAI Agents integration is skipped because the `openai-agents` distribution is not installed, and both agents get `invoke_agent` and `chat` spans.

## Actual
```
agents.py is running
init returned; agents.py already imported: True
sent span: chat test
sent span: invoke_agent late
sent span: turn
```
`agents.py` runs inside `init()`. Only `late` gets spans; `early` sends none (running only `early` sends just `turn`). With the `KeyError` version, the `KeyError` escapes `sentry_sdk.init()` and the app crashes at startup.

## Cause
- [`openai_agents/__init__.py` L17-27](https://github.com/getsentry/sentry-python/blob/3.1.0/sentry_sdk/integrations/openai_agents/__init__.py#L17-L27) runs `import agents`, then `from agents.version import ...`. The comment there knows `agents` is too generic, but the first import has already executed the app's module.
- [`integrations/__init__.py` `iter_default_integrations` L40-47](https://github.com/getsentry/sentry-python/blob/3.1.0/sentry_sdk/integrations/__init__.py#L40-L47) imports every auto-enabling integration before any `setup_once` runs, and catches only `DidNotEnable` and `SyntaxError`.
- [`pydantic_ai/__init__.py` L142-152](https://github.com/getsentry/sentry-python/blob/3.1.0/sentry_sdk/integrations/pydantic_ai/__init__.py#L142-L152) adds its hooks by patching `Agent.__init__` in `setup_once`, so agents built earlier never get them.

A fix: check `importlib.metadata.version("openai-agents")` before `import agents`, and raise `DidNotEnable` if it is missing.

## Workaround
Rename the app's module, or turn off auto-enabling and list the integrations you need (checked: `early` then gets spans):
```python
from sentry_sdk.integrations.pydantic_ai import PydanticAIIntegration
sentry_sdk.init(..., auto_enabling_integrations=False, integrations=[PydanticAIIntegration()])
```
`disabled_integrations=[OpenAIAgentsIntegration()]` does not help: importing that class runs `import agents` too.

## Who it affects
Any app with a top-level `agents` module or package, whether or not it uses OpenAI Agents. The spans silently go missing for pydantic-ai apps that build agents at import time in that module, which is the usual pattern.
