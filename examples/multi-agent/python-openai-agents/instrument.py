import os

import sentry_sdk

from users import user_for


# sentry-manual: drop-opted-out
def sample_trace(context) -> float:
    """Record every request, except those of users who opted out."""
    headers = dict(context.get("asgi_scope", {}).get("headers", []))
    user = user_for(headers.get(b"authorization", b"").decode())
    return 0.0 if user and user.opted_out else 1.0


# sentry-manual: drop-opted-out, no-raw-user
sentry_sdk.init(
    dsn=os.environ.get("SENTRY_DSN"),
    traces_sampler=sample_trace,
    ignore_spans=[{"attributes": {"url.path": "/healthz"}}],
    data_collection={"user_info": False},
)
