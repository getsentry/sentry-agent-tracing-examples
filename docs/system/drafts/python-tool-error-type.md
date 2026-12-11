# pydantic-ai and OpenAI Agents: a failed tool's span has error status but no `error.type`

**Target repo:** `getsentry/sentry-python`
**Status:** draft (do not file without repo owner approval)
**Versions:** sentry-sdk 3.1.0 (unchanged on `master` and 3.2.0b1), pydantic-ai-slim 2.80.0, openai-agents 0.27.0; checked 2026-12-11

## Problem
When a tool raises, the `gen_ai.execute_tool` span gets error status but no `error.type`. Sentry's agent tracing docs ask for both: "If an operation fails, set the span status to `error` and set `error.type` to a low-cardinality error code or exception class" ([Python manual instrumentation](https://docs.sentry.io/platforms/python/agent-tracing/manual-instrumentation/)). Without it, users can't tell or filter failed tool calls by kind of failure, for example "order not found" from a timeout. No upstream issue or PR found.

## Steps to reproduce
```python
import sentry_sdk
from pydantic_ai import Agent, ToolFailed

sentry_sdk.init(dsn="...", traces_sample_rate=1.0)
agent = Agent("openai:gpt-4o-mini", name="support")

@agent.tool_plain
def get_order(order_id: str) -> dict:
    raise ToolFailed(f"There is no order {order_id}.")

with sentry_sdk.start_span(name="turn"):
    agent.run_sync("Where is order 9?")
```
For OpenAI Agents, a `@function_tool` that raises `KeyError` shows the same.
Examples: https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/chat/python-pydantic-ai and https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/multi-agent/python-openai-agents

## Expected
`execute_tool get_order`: `sentry.op = gen_ai.execute_tool`, status `error`, `error.type = "ToolFailed"` (the exception's class name).

## Actual
`execute_tool get_order`: status `error`; attributes `gen_ai.operation.name`, `gen_ai.tool.name`, `gen_ai.tool.call.arguments`, `gen_ai.agent.name`; no `error.type`.

## Cause
- pydantic-ai: [`sentry_wrap_tool_execute` in `pydantic_ai/__init__.py` L90-119](https://github.com/getsentry/sentry-python/blob/3.1.0/sentry_sdk/integrations/pydantic_ai/__init__.py#L90-L119) lets the exception leave the span's `with` block. [`Span.__exit__` in `traces.py` L287-297](https://github.com/getsentry/sentry-python/blob/3.1.0/sentry_sdk/traces.py#L287-L297) then sets only the status.
- OpenAI Agents: the library catches tool exceptions. The integration sets error status in two places, neither with `error.type`: [`update_execute_tool_span` in `openai_agents/spans/execute_tool.py` L30-43](https://github.com/getsentry/sentry-python/blob/3.1.0/sentry_sdk/integrations/openai_agents/spans/execute_tool.py#L30-L43), when the result starts with `"An error occurred while running the tool"` (openai-agents' default `failure_error_function` text), and [`sentry_attach_error_to_current_span` in `openai_agents/patches/error_tracing.py` L48-59](https://github.com/getsentry/sentry-python/blob/3.1.0/sentry_sdk/integrations/openai_agents/patches/error_tracing.py#L48-L59).

## Workaround
None without wrapping every tool. A `before_send_span` can add a constant such as `error.type = "tool_error"` to failed tool spans, but loses the exception class.

## Who it affects
Every pydantic-ai and OpenAI Agents app whose tools can fail, on every failed call. The same gap exists in the JavaScript SDK's Vercel AI and Flue integrations (separate drafts).
