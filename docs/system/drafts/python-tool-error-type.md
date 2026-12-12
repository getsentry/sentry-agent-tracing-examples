# pydantic-ai and OpenAI Agents: reconsider setting `error.type` on failed tool spans

**Target repo:** `getsentry/sentry-python`
**Status:** draft (do not file without repo owner approval)
**Kind:** feature request
**Versions:** sentry-sdk 3.1.0 (unchanged on `master` and 3.2.0b1), pydantic-ai-slim 2.80.0, openai-agents 0.27.0; checked 2026-12-11

## Problem
When a tool fails, the `execute_tool` span gets error status but no `error.type`, so failed tool calls can't be told apart or filtered by kind (for example "order not found" from a timeout).

This was a deliberate choice: [#5189](https://github.com/getsentry/sentry-python/issues/5189) removed `error.type` and `error.message` from the OpenAI Agents integration because "we do not set `span.status`, `error.type` or `error.message` attributes anywhere else", done in [PR #5986](https://github.com/getsentry/sentry-python/pull/5986) (April 2026). Sentry's guidance has become explicit since. In September 2026 ([getsentry/sentry-docs#19525](https://github.com/getsentry/sentry-docs/pull/19525)) the [Python manual instrumentation docs](https://docs.sentry.io/platforms/python/agent-tracing/manual-instrumentation/) added: "If an operation fails, set the span status to `error` and set `error.type` to a low-cardinality error code or exception class", and their tool example sets `error.type` to `type(exc).__name__`. So apps that instrument by hand record what the built-in integrations don't, and the same tool failure looks different depending on how it was traced. No issue reopens #5189.

## Steps to reproduce
pydantic-ai, offline:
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
OpenAI Agents, offline (same `show` and `init` as above):
```python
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

## Expected
- pydantic-ai: `execute_tool get_order error error.type = ToolFailed`. The integration sees the exception, so it can use the class name.
- OpenAI Agents: the library catches the exception and gives the integration only a generic message ([`agents/tool.py`, `_build_handled_function_tool_error_handler`](https://github.com/openai/openai-agents-python/blob/v0.27.0/src/agents/tool.py)), so the class is gone. A fixed low-cardinality value such as `error.type = "tool_error"` is an acceptable fallback whenever the class is not available.

## Actual
Both print `execute_tool get_order error error.type = None`.

## Cause
- pydantic-ai: [`sentry_wrap_tool_execute` L90-119](https://github.com/getsentry/sentry-python/blob/3.1.0/sentry_sdk/integrations/pydantic_ai/__init__.py#L90-L119) lets the exception leave the span, and [`Span.__exit__` L287-297](https://github.com/getsentry/sentry-python/blob/3.1.0/sentry_sdk/traces.py#L287-L297) sets only the status.
- OpenAI Agents: [`update_execute_tool_span` L30-43](https://github.com/getsentry/sentry-python/blob/3.1.0/sentry_sdk/integrations/openai_agents/spans/execute_tool.py#L30-L43) and [`sentry_attach_error_to_current_span` L48-59](https://github.com/getsentry/sentry-python/blob/3.1.0/sentry_sdk/integrations/openai_agents/patches/error_tracing.py#L48-L59) set only the status, as #5986 left them.

## Workaround
A `before_send_span` can add `error.type = "tool_error"` to failed `execute_tool` spans, but loses the exception class.

## Who it affects
pydantic-ai and OpenAI Agents apps whose tools can fail and that filter or group tool errors in Sentry.
