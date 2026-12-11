# `sentry_sdk.init()` imports and runs an app's own `agents.py`, even when `openai-agents` is not installed

**Target repo:** `getsentry/sentry-python`
**Status:** draft (do not file without repo owner approval)
**Versions:** sentry-sdk 3.1.0 (also unchanged on `master` and 3.2.0b1), pydantic-ai-slim 2.80.0, Python 3.14; checked 2026-12-11

## Problem
The auto-enabled OpenAI Agents integration checks for its library with a bare `import agents`. In an app with its own top-level `agents.py` or `agents/` package (a common name in agent apps), that import runs the app's module in the middle of `sentry_sdk.init()`. If the module raises, `init()` crashes. If it builds a pydantic-ai `Agent`, that agent is built before the pydantic-ai integration patches `Agent.__init__`, so it gets no `invoke_agent`, `chat` or `execute_tool` spans, with no error or log.
Related: [#5140](https://github.com/getsentry/sentry-python/issues/5140) / [PR #5150](https://github.com/getsentry/sentry-python/pull/5150) added tests that a shadowing module ends in `DidNotEnable`, but not that the module is never executed.

## Steps to reproduce
No `openai-agents` installed; `pydantic-ai-slim` installed.
```python
# agents.py (the app's own module)
print("agents.py ran during sentry_sdk.init")
from pydantic_ai import Agent
agent = Agent("test")

# main.py
import sentry_sdk
sentry_sdk.init(dsn="...", traces_sample_rate=1.0)
from agents import agent
```
Run `python main.py`. To see the crash instead, make `agents.py` read `os.environ["SOME_KEY_SET_LATER"]`.
None of the examples in this repo hits it; they avoid the module name.

## Expected
`sentry_sdk.init()` does not import or run app modules. The OpenAI Agents integration is skipped when the `openai-agents` distribution is not installed, and `agent` gets Sentry's hooks like any agent built after `init()`.

## Actual
- `agents.py ran during sentry_sdk.init` prints before `init()` returns.
- `agent`'s capabilities hold no Sentry `Hooks` (an `Agent` built after `init()` does), so its runs produce no `gen_ai.*` spans from the pydantic-ai integration.
- If `agents.py` raises anything other than `ImportError`, the exception (here `KeyError`) escapes `sentry_sdk.init()`.

## Cause
- [`openai_agents/__init__.py` L17-27](https://github.com/getsentry/sentry-python/blob/3.1.0/sentry_sdk/integrations/openai_agents/__init__.py#L17-L27) runs `import agents`, then `from agents.version import ...`. The comment there knows `agents` is too generic, but the first import has already executed the app's module.
- [`integrations/__init__.py` `iter_default_integrations` L40-47](https://github.com/getsentry/sentry-python/blob/3.1.0/sentry_sdk/integrations/__init__.py#L40-L47) imports every auto-enabling integration before any `setup_once` runs, and catches only `DidNotEnable` and `SyntaxError`.
- [`pydantic_ai/__init__.py` L142-152](https://github.com/getsentry/sentry-python/blob/3.1.0/sentry_sdk/integrations/pydantic_ai/__init__.py#L142-L152) adds its hooks by patching `Agent.__init__` in `setup_once`, so agents built earlier never get them.

A fix: check `importlib.metadata.version("openai-agents")` before `import agents`, and raise `DidNotEnable` if it is missing.

## Workaround
Rename the app's module (for example `travel_desk.py`), or turn off auto-enabling and list the integrations you need (checked: `agent` then gets Sentry's hooks):
```python
from sentry_sdk.integrations.pydantic_ai import PydanticAIIntegration
sentry_sdk.init(..., auto_enabling_integrations=False, integrations=[PydanticAIIntegration()])
```
`disabled_integrations=[OpenAIAgentsIntegration()]` does not help: importing that class runs `import agents` too.

## Who it affects
Any app with a top-level `agents` module or package, whether or not it uses OpenAI Agents. The spans silently go missing for pydantic-ai apps that build agents at import time in that module, which is the usual pattern.
