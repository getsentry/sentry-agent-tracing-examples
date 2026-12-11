# Feature request: there is no way to mask personal data in recorded prompts and replies, only to record all of it or none

**Target repo:** `getsentry/sentry-python` (the same gap likely exists in other SDKs; not checked)
**Status:** draft (do not file without repo owner approval)
**Versions:** sentry-sdk 3.1.0 (unchanged on `master` and 3.2.0b1); checked 2026-12-11

## Problem
`data_collection={"gen_ai": {"inputs": ..., "outputs": ...}}` takes two booleans: the SDK records prompts and replies in full, or not at all. An app that wants the content for debugging but must not send emails, card numbers or phone numbers has to write a `before_send_span` that knows which attributes hold AI content. That list is easy to get wrong, because integrations also write deprecated names for the same content (see the draft on `gen_ai.request.messages`). Langfuse (`mask`), LangSmith (`hide_inputs` / `hide_outputs` as functions) and Logfire (`ScrubbingOptions(callback=...)`) each offer a hook for this. No upstream issue or PR found.

## Steps to reproduce
What an app must write today, to keep the content but mask emails:
```python
import re, sentry_sdk

EMAIL = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+\w")

def mask_ai_content(span, hint):
    for name, value in span["attributes"].items():
        if name.startswith("gen_ai.") and isinstance(value, str):
            span["attributes"][name] = EMAIL.sub("[email]", value)
    return span

sentry_sdk.init(dsn="...", traces_sample_rate=1.0, before_send_span=mask_ai_content)
```
Example: https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/classifier/python-typesafe (`redact.py`)

## Expected
One option, for example:
```python
sentry_sdk.init(..., data_collection={"gen_ai": {"mask": lambda text: EMAIL.sub("[email]", text)}})
```
called with each piece of text content (message parts, system instructions, tool arguments and results) before the integration sets it on a span, whatever the attribute's name.

## Actual
`_gen_ai_from_value` accepts only `inputs` and `outputs` ([`data_collection.py` L223-227](https://github.com/getsentry/sentry-python/blob/3.1.0/sentry_sdk/data_collection.py#L223-L227)). The app's hook must run on every span, match attribute names itself, and parse or regex over JSON-encoded message lists.

## Cause
Missing feature; no masking hook exists in `data_collection`.

## Workaround
The `before_send_span` above. It masks every `gen_ai.*` string, including model names and ids, and does not cover the same text when it appears in error reports or logs (for example a provider's error message quoting the email), which need `before_send` and `before_send_log` as well.

## Who it affects
Apps with personal data in prompts (support, sales, health, finance) that want AI content in Sentry. Today they either turn content off and lose the transcript, or maintain their own list of attribute names.
