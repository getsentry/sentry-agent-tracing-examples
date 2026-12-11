# Draft upstream issue: `sentry_sdk.init()` runs an app's own `agents.py`

**Target repo:** `getsentry/sentry-python`
**Status:** draft (do not file without repo owner approval)

## Summary

The auto-enabled OpenAI Agents integration checks for its library with `import agents`. In an app that has its own top-level `agents.py` or `agents/` package, a common name in an agent app, that import runs the app's module in the middle of `sentry_sdk.init()`, even when the OpenAI Agents SDK is not installed.

## Reproduction

sentry-sdk 3.1.0, no `openai-agents` installed:

```python
# agents.py
print("agents.py ran during sentry_sdk.init")

# main.py
import sentry_sdk
sentry_sdk.init()
print("init done")
```

Prints `agents.py ran during sentry_sdk.init`, then `init done`.

## Impact

Any agent built in that module is built before the later integrations patch their libraries. With pydantic-ai, which Sentry patches in `Agent.__init__`, every `invoke_agent` and `execute_tool` span is missing, with no error or log. Only the raw OpenAI client's chat spans remain.

## Expected behavior

The integration checks that the `openai-agents` distribution is installed (`importlib.metadata.version("openai-agents")`, as the pydantic-ai integration does for its own) before it imports `agents`.
