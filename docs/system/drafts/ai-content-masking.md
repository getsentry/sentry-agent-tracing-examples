# Draft upstream issue: A masking hook for recorded AI content

**Target repo:** `getsentry/sentry-python` (and the other SDKs)
**Status:** draft (do not file without repo owner approval)

## Summary

For prompts and replies the Python SDK offers all or nothing: `data_collection.gen_ai` records content or leaves it out. An app that wants to keep the content but mask personal data must write a `before_send_span` that knows which attributes hold content. That list is easy to get wrong, because integrations also write [deprecated names](python-deprecated-ai-attributes.md) for it. Langfuse (`mask`), LangSmith and Logfire all have a hook for this.

## Expected behavior

One option, for example `data_collection={"gen_ai": {"mask": fn}}`, called with each content value before it is put on a span, in every SDK.
