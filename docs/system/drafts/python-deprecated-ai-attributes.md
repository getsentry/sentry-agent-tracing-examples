# Comment for #8426: deprecated AI attribute names let prompts and replies past `before_send_span` hooks

**Target repo:** `getsentry/sentry-python`
**Status:** draft comment for getsentry/sentry-python#8426, do not post without repo owner approval
**Kind:** bug
**Versions:** sentry-sdk 3.1.0 (unchanged on `master` and 3.2.0b1), pydantic-ai-slim 2.80.0, openai-agents 0.27.0; checked 2026-12-11

## Comment to post on [#8426](https://github.com/getsentry/sentry-python/issues/8426)

One effect of the deprecated names that this issue doesn't mention yet: privacy hooks written for the documented names miss the content.

Ingest renames the deprecated attributes, so the Conversations view looks right. But `before_send_span` runs in the SDK, before that rename. A hook that drops `gen_ai.input.messages` and `gen_ai.output.messages`, the names in the docs, lets the prompt and reply through, because the pydantic-ai, OpenAI Agents and OpenAI integrations write them as:

| Written | Documented name | Integrations |
| --- | --- | --- |
| `gen_ai.request.messages` | `gen_ai.input.messages` | pydantic-ai, OpenAI Agents, OpenAI |
| `gen_ai.response.text` | `gen_ai.output.messages` | pydantic-ai (`invoke_agent` span), OpenAI Agents, OpenAI |
| `gen_ai.request.available_tools` | `gen_ai.tool.definitions` | pydantic-ai |

pydantic-ai `chat` spans already write `gen_ai.output.messages`, so one hook can work on one span and fail on its parent.

Reproduction (pydantic-ai, no network):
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
It prints:
```
chat test ['gen_ai.request.messages']
invoke_agent a ['gen_ai.request.messages', 'gen_ai.response.text']
turn []
```
Both AI spans still send the prompt with the email under `gen_ai.request.messages`, and `invoke_agent` still sends the reply under `gen_ai.response.text`.

Until the names change, a hook has to drop both spellings:
```python
for name in ("gen_ai.input.messages", "gen_ai.request.messages",
             "gen_ai.output.messages", "gen_ai.response.text"):
    span["attributes"].pop(name, None)
```
It would help to call this out in the changelog when the rename ships, since hooks written against the old names will then stop matching.

## Notes for the repo owner (not part of the comment)
Related open issues per integration: [#5758](https://github.com/getsentry/sentry-python/issues/5758) (pydantic-ai), [#5759](https://github.com/getsentry/sentry-python/issues/5759) (openai-agents), [#5754](https://github.com/getsentry/sentry-python/issues/5754) (openai). Source lines: [`pydantic_ai/spans/invoke_agent.py` L123](https://github.com/getsentry/sentry-python/blob/3.1.0/sentry_sdk/integrations/pydantic_ai/spans/invoke_agent.py#L123), [`openai_agents/utils.py` L123](https://github.com/getsentry/sentry-python/blob/3.1.0/sentry_sdk/integrations/openai_agents/utils.py#L123).
