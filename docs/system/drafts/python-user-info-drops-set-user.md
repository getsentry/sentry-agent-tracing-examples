# `data_collection={"user_info": False}` also drops the user the app set with `set_user` from spans, logs and metrics

**Target repo:** `getsentry/sentry-python`
**Status:** draft (do not file without repo owner approval)
**Versions:** sentry-sdk 3.1.0 (unchanged on `master` and 3.2.0b1); checked 2026-12-11

## Problem
The docs describe `user_info` as "Populate `user.*` fields (`id`, `email`, `username`, `ip_address`) from instrumentation" ([options](https://docs.sentry.io/platforms/python/configuration/options/#data_collection)). With it off, a user the app sets on purpose with `sentry_sdk.set_user()` still appears on error events, but not on spans, logs or metrics. So an app that wants "no IP address or automatic user data, but a pseudonymous id I choose" loses user grouping in Explore and the AI views, and sees errors and spans disagree about who the user was. No upstream issue or PR found.

## Steps to reproduce
```python
import sentry_sdk

sentry_sdk.init(dsn="...", traces_sample_rate=1.0, data_collection={"user_info": False})
sentry_sdk.set_user({"id": "user-hash-123"})
with sentry_sdk.start_span(name="work"):
    sentry_sdk.capture_message("hello")
```
Run it with `user_info` `True` and `False` and compare what is sent.
Example: https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/multi-agent/python-openai-agents

## Expected
With `user_info: False`, the SDK collects no user data on its own (no IP address from requests), and the span `work` still has `user.id = "user-hash-123"`, like the error event.

## Actual
| | `user_info: True` | `user_info: False` |
| --- | --- | --- |
| Error event `user` | `{"id": "user-hash-123"}` | `{"id": "user-hash-123"}` |
| Span `work`, attribute `user.id` | `"user-hash-123"` | missing |

## Cause
[`Scope._apply_user_attributes_to_telemetry` in `scope.py` L1436-1459](https://github.com/getsentry/sentry-python/blob/3.1.0/sentry_sdk/scope.py#L1436-L1459), which copies the scope's user onto spans, logs and metrics, returns early when `data_collection["user_info"]` is false. For error events, [`_apply_user_to_event` L1366-1370](https://github.com/getsentry/sentry-python/blob/3.1.0/sentry_sdk/scope.py#L1366-L1370) has no such check. The integrations that call `set_user` (Django, Flask, Starlette, Litestar, Pyramid, AWS Lambda, ...) already check `user_info` themselves first, so the check in the scope mostly removes what the app set.

## Workaround
Set the id a second time as an attribute:
```python
sentry_sdk.set_user({"id": hashed})
sentry_sdk.get_isolation_scope().set_attribute("user.id", hashed)
```

## Who it affects
Apps that turn `user_info` off for privacy but still identify users themselves, for example with a hashed id. Every span, log and metric they send lacks the user.
