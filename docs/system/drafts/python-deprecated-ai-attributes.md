# pydantic-ai, OpenAI Agents and OpenAI write deprecated AI attribute names, so privacy code written for the documented names misses prompts

**Target repo:** `getsentry/sentry-python`
**Status:** draft (do not file without repo owner approval). Already tracked upstream: post the privacy point below as a comment on [#8426](https://github.com/getsentry/sentry-python/issues/8426) rather than filing a new issue.
**Versions:** sentry-sdk 3.1.0 (unchanged on `master` and 3.2.0b1), pydantic-ai-slim 2.80.0, openai-agents 0.27.0; checked 2026-12-11

## Problem
These integrations write prompt and reply content under names that [sentry-conventions](https://github.com/getsentry/sentry-conventions) marks deprecated, without the replacements. Sentry renames them on ingest (their deprecation status is `normalize`), so the Conversations view still works. But `before_send_span` runs in the SDK, before that rename: a hook that masks or drops `gen_ai.input.messages`, the documented name, silently lets the prompt through. Already tracked in [#8426](https://github.com/getsentry/sentry-python/issues/8426) (all deprecated attributes), [#5758](https://github.com/getsentry/sentry-python/issues/5758) (pydantic-ai), [#5759](https://github.com/getsentry/sentry-python/issues/5759) (openai-agents) and [#5754](https://github.com/getsentry/sentry-python/issues/5754) (openai), all open; none mentions the privacy effect.

## Steps to reproduce
```python
import sentry_sdk
from pydantic_ai import Agent

def drop_prompts(span, hint):
    span["attributes"].pop("gen_ai.input.messages", None)
    return span

sentry_sdk.init(dsn="...", traces_sample_rate=1.0, before_send_span=drop_prompts)
with sentry_sdk.start_span(name="turn"):
    Agent("openai:gpt-4o-mini", name="a").run_sync("My email is jane@example.com")
```
Examples: https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/chat/python-pydantic-ai and https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/multi-agent/python-openai-agents

## Expected
The prompt is under `gen_ai.input.messages`, the hook removes it, and the email never reaches Sentry.

## Actual
The prompt is under `gen_ai.request.messages` on the `chat` and `invoke_agent` spans and reaches Sentry. Names written, from the 3.1.0 source (pydantic-ai also checked on captured spans):

| Written | Replacement | Integrations |
| --- | --- | --- |
| `gen_ai.request.messages` | `gen_ai.input.messages` | pydantic-ai, OpenAI Agents, OpenAI |
| `gen_ai.response.text` | `gen_ai.output.messages` | pydantic-ai (`invoke_agent` span), OpenAI Agents, OpenAI |
| `gen_ai.request.available_tools` | `gen_ai.tool.definitions` | pydantic-ai |

pydantic-ai `chat` spans already write `gen_ai.output.messages`, so one span mixes old and new names.

## Cause
For example [`pydantic_ai/spans/ai_client.py` L203](https://github.com/getsentry/sentry-python/blob/3.1.0/sentry_sdk/integrations/pydantic_ai/spans/ai_client.py#L203), [`pydantic_ai/spans/invoke_agent.py` L123 and L148](https://github.com/getsentry/sentry-python/blob/3.1.0/sentry_sdk/integrations/pydantic_ai/spans/invoke_agent.py#L123), [`pydantic_ai/utils.py` L91](https://github.com/getsentry/sentry-python/blob/3.1.0/sentry_sdk/integrations/pydantic_ai/utils.py#L91), [`openai_agents/utils.py` L123 and L159](https://github.com/getsentry/sentry-python/blob/3.1.0/sentry_sdk/integrations/openai_agents/utils.py#L123). #8426 lists every file.

## Workaround
Match both names in privacy hooks, or every `gen_ai.*` string attribute:
```python
for name in ("gen_ai.input.messages", "gen_ai.request.messages", "gen_ai.response.text"):
    span["attributes"].pop(name, None)
```

## Who it affects
Users of these three integrations who mask or drop AI content in `before_send_span`, following the documented attribute names. Everyone else sees no difference, because ingest renames the attributes.
