# Draft upstream issue: `data_collection.user_info: False` also drops the user set with `set_user` from spans

**Target repo:** `getsentry/sentry-python`
**Status:** draft (do not file without repo owner approval)

## Summary

In sentry-sdk 3.1.0, `data_collection={"user_info": False}` stops the SDK from collecting user data by itself, such as the IP address. But `Scope._apply_user_attributes_to_telemetry` (`scope.py`) also returns early on that option, so the user an app sets on purpose with `sentry_sdk.set_user({"id": ...})` is left out of spans, logs and metrics.

An app that wants "no automatic user data, but a pseudonymous id I choose" can't say so. Today it has to repeat the id:

```python
sentry_sdk.set_user({"id": hashed})
sentry_sdk.get_isolation_scope().set_attribute("user.id", hashed)
```

## Expected behavior

`user_info` controls what the SDK collects by itself. Values from `set_user` are always sent.
