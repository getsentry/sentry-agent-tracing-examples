# Python apps that make AI decisions get no `gen_ai.decide` spans unless they find and add `TypeSafeIntegration` by hand

**Target repo:** `getsentry/sentry-python`
**Status:** draft (do not file without repo owner approval)
**Versions:** sentry-sdk 3.1.0 (unchanged on `master` and 3.2.0b1), typesafe-sdk 0.7.6, openai 3.66.0, pydantic-ai-slim 2.80.0; checked 2026-12-11

## Problem
Decision APIs answer typed questions (yes/no, pick one, score) instead of writing text; Sentry records them as `gen_ai.decide` spans. In Python, only TypeSafe is traced, and only if the app adds `TypeSafeIntegration()` itself, as the [TypeSafe docs page](https://docs.sentry.io/platforms/python/agent-tracing/typesafe/) says. An app that installs `typesafe-sdk` and follows the general setup sees its agents but none of the decisions that route work to them. The JavaScript SDK enables its TypeSafe integration by default (since 11.1.0) and also traces OpenAI `decisions.create` (11.8.0) and Google GenAI decisions (11.14.0). No upstream issue or PR found.

## Steps to reproduce
```python
import asyncio, sentry_sdk
from typesafe_sdk import AsyncTypeSafeClient, Noul

sentry_sdk.init(dsn="...", traces_sample_rate=1.0)  # no TypeSafeIntegration()
client = AsyncTypeSafeClient(api_key="...", model="typesafe/jev-1.13")

async def main():
    with sentry_sdk.start_span(name="triage"):
        await client.system_one({"email": "Where is my refund?"},
                                {"for_support": Noul(instructions="Is this a support request?")})
asyncio.run(main())
```
Example (adds the integration by hand): https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/classifier/python-typesafe

## Expected
A `gen_ai.decide` span (`gen_ai.operation.name = decide`, name `decide typesafe/jev-1.13`) under `triage`, as there is when `TypeSafeIntegration()` is listed. The same for `openai` `client.decisions.create(...)` and pydantic-ai decision models (`DecisionModel.decide`, for example `OpenRouterDecisionsModel`).

## Actual
Only the `triage` span. With `TypeSafeIntegration()` listed, the `gen_ai.decide` span appears. OpenAI `decisions.create` and pydantic-ai decision models produce no `gen_ai.decide` span either way.

## Cause
- `sentry_sdk.integrations.typesafe.TypeSafeIntegration` exists and has a minimum version (`"typesafe": (0, 7)` in [`integrations/__init__.py` L180](https://github.com/getsentry/sentry-python/blob/3.1.0/sentry_sdk/integrations/__init__.py#L180)), but is not in [`_AUTO_ENABLING_INTEGRATIONS` (L72-112)](https://github.com/getsentry/sentry-python/blob/3.1.0/sentry_sdk/integrations/__init__.py#L72-L112).
- Neither [`openai.py`](https://github.com/getsentry/sentry-python/blob/3.1.0/sentry_sdk/integrations/openai.py) nor `sentry_sdk/integrations/pydantic_ai/` nor `google_genai/` contains any decision instrumentation.
- Google GenAI: `google/genai/decisions.py` exists in [googleapis/python-genai](https://github.com/googleapis/python-genai/tree/main/google/genai); not tested.

## Workaround
For TypeSafe only:
```python
from sentry_sdk.integrations.typesafe import TypeSafeIntegration
sentry_sdk.init(..., integrations=[TypeSafeIntegration()])
```
For the others, none short of manual `gen_ai.decide` spans.

## Who it affects
Python apps that classify or route with TypeSafe (silently missing spans until someone finds the option), and all Python users of OpenAI's, Google's or pydantic-ai's decision APIs.
