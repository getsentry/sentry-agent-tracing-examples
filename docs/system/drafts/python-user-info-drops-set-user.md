# `data_collection={"user_info": False}` also drops the user the app set with `set_user` from spans, logs and metrics

**Target repo:** `getsentry/sentry-python`
**Status:** draft (do not file without repo owner approval)
**Kind:** bug
**Versions:** sentry-sdk 3.1.0 (unchanged on `master` and 3.2.0b1); checked 2026-12-11

## Problem
The docs describe `user_info` as "Populate `user.*` fields (`id`, `email`, `username`, `ip_address`) from instrumentation" ([options](https://docs.sentry.io/platforms/python/configuration/options/#data_collection)). With it off, a user the app sets on purpose with `sentry_sdk.set_user()` still appears on error events, but not on spans, logs or metrics. So an app that wants "no IP address or automatic user data, but a pseudonymous id I choose" loses user grouping in Explore and the AI views, and sees errors and spans disagree about who the user was. No upstream issue or PR found.

## Steps to reproduce
```python
import os, sys, sentry_sdk

user_info = sys.argv[1] == "on"
sentry_sdk.init(dsn=os.environ["SENTRY_DSN"], traces_sample_rate=1.0,
                data_collection={"user_info": user_info})
sentry_sdk.set_user({"id": "user-hash-123"})
with sentry_sdk.start_span(name="work"):
    sentry_sdk.capture_message("hello")
    sentry_sdk.logger.info("did work")
    sentry_sdk.metrics.count("work.done", 1)
sentry_sdk.flush()
```
Run `python repro.py on` and `python repro.py off` and compare what is sent (checked with an in-memory transport).

## Expected
With `user_info: False`, the SDK collects no user data on its own (no IP address from requests), and the span, log and metric still carry `user.id = "user-hash-123"`, like the error event.

## Actual
| | `user_info: True` | `user_info: False` |
| --- | --- | --- |
| Error event `user` | `{"id": "user-hash-123"}` | `{"id": "user-hash-123"}` |
| Span `work`, attribute `user.id` | `"user-hash-123"` | missing |
| Log `did work`, attribute `user.id` | `"user-hash-123"` | missing |
| Metric `work.done`, attribute `user.id` | `"user-hash-123"` | missing |

## Cause
[`Scope._apply_user_attributes_to_telemetry` in `scope.py` L1436-1459](https://github.com/getsentry/sentry-python/blob/3.1.0/sentry_sdk/scope.py#L1436-L1459), which copies the scope's user onto spans, logs and metrics, returns early when `data_collection["user_info"]` is false. For error events, [`_apply_user_to_event` L1366-1370](https://github.com/getsentry/sentry-python/blob/3.1.0/sentry_sdk/scope.py#L1366-L1370) has no such check. The integrations that call `set_user` (Django, Flask, Starlette, Litestar, Pyramid, AWS Lambda, ...) already check `user_info` themselves first, so the check in the scope mostly removes what the app set.

Before changing it, could you say what `user_info: False` is meant to promise? Two readings fit the docs: "the SDK collects no user data itself" (then `set_user` should reach all telemetry) or "no user data leaves the app at all" (then error events should drop it too). Either way, errors and the other telemetry should agree.

## Workaround
Set the id a second time as an attribute (checked: the span, log and metric then carry it):
```python
sentry_sdk.set_user({"id": hashed})
sentry_sdk.get_isolation_scope().set_attribute("user.id", hashed)
```

## Who it affects
Apps that turn `user_info` off for privacy but still identify users themselves, for example with a hashed id. Every span, log and metric they send lacks the user.
