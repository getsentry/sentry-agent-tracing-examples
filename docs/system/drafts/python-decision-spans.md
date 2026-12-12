# Enable `TypeSafeIntegration` by default, like the other AI integrations

**Target repo:** `getsentry/sentry-python`
**Status:** draft (do not file without repo owner approval)
**Kind:** feature request
**Versions:** sentry-sdk 3.1.0 (unchanged on `master` and 3.2.0b1), typesafe-sdk 0.7.6; checked 2026-12-11

## Problem
TypeSafe answers typed questions (yes/no, pick one, score) instead of writing text; Sentry records each call as a `gen_ai.decide` span. In Python this works only if the app adds `TypeSafeIntegration()` itself, as the [TypeSafe docs page](https://docs.sentry.io/platforms/python/agent-tracing/typesafe/) says. That matches the docs, so this is not a bug, but it is the odd one out:

- The other AI integrations (OpenAI, Anthropic, pydantic-ai, OpenAI Agents, LangChain, ...) are auto-enabled when their library is installed. An app that follows the general setup sees its agents and model calls, but not the TypeSafe decisions that route work to them, and nothing tells it why.
- The JavaScript SDK already enables its TypeSafe integration by default: `typesafeIntegration()` is in `getTracingIntegrations()` ([`server-utils/src/integrations/index.ts`](https://github.com/getsentry/sentry-javascript/blob/develop/packages/server-utils/src/integrations/index.ts)), which the Node SDK adds whenever tracing is on.

No upstream issue or PR found.

## Steps to reproduce
```python
import asyncio, os, sentry_sdk
from typesafe_sdk import AsyncTypeSafeClient, Noul

original = AsyncTypeSafeClient.system_one
sentry_sdk.init(dsn=os.environ["SENTRY_DSN"], traces_sample_rate=1.0)  # no TypeSafeIntegration()
print("TypeSafe calls traced:", AsyncTypeSafeClient.system_one is not original)

client = AsyncTypeSafeClient(api_key=os.environ["TYPESAFE_API_KEY"])  # the client's default model

async def main():
    with sentry_sdk.start_span(name="triage"):
        await client.system_one({"email": "Where is my refund?"},
                                {"for_support": Noul(instructions="Is this a support request?")})

asyncio.run(main())
sentry_sdk.flush()
```
The first print needs no network. The call needs a TypeSafe key.

## Expected
`TypeSafe calls traced: True`, and a `gen_ai.decide` span (named `decide <model>`) under `triage`, as there is when `TypeSafeIntegration()` is listed.

## Actual
`TypeSafe calls traced: False` (checked offline; with `integrations=[TypeSafeIntegration()]` it prints `True`). The enabled integrations include `OpenAIIntegration` and `PydanticAIIntegration` but not `TypeSafeIntegration`. The `triage` span and the HTTP span for the request (`POST https://api.typesafe.ai/v1/systemone`, from the HTTPX integration) are sent, but no `gen_ai.decide` span.

## Cause
`TypeSafeIntegration` has a minimum version entry (`"typesafe": (0, 7)` in [`integrations/__init__.py` L180](https://github.com/getsentry/sentry-python/blob/3.1.0/sentry_sdk/integrations/__init__.py#L180)) but is not in [`_AUTO_ENABLING_INTEGRATIONS` (L72-112)](https://github.com/getsentry/sentry-python/blob/3.1.0/sentry_sdk/integrations/__init__.py#L72-L112). Adding `"sentry_sdk.integrations.typesafe.TypeSafeIntegration"` there would do it; the integration already raises `DidNotEnable` when `typesafe_sdk` is missing.

## Workaround
```python
from sentry_sdk.integrations.typesafe import TypeSafeIntegration
sentry_sdk.init(..., integrations=[TypeSafeIntegration()])
```

## Who it affects
Python apps that classify or route with TypeSafe and rely on auto-enabling: their decision spans are missing until someone finds the option. Decision APIs from other providers (OpenAI, Google, pydantic-ai decision models) were not checked for this report.
