import logging
import os
from contextvars import ContextVar

import sentry_sdk
from sentry_sdk.integrations.logging import LoggingIntegration

from users import user_for

# sentry-manual: drop-opted-out
opted_out: ContextVar[bool] = ContextVar("opted_out", default=False)


# sentry-manual: drop-opted-out
def sample_trace(context) -> float:
    """Record every request, except those of users who opted out."""
    headers = dict(context.get("asgi_scope", {}).get("headers", []))
    user = user_for(headers.get(b"authorization", b"").decode())
    return 0.0 if user and user.opted_out else 1.0


# sentry-manual: drop-opted-out
def drop_if_opted_out(item, hint):
    """Send no error or log for a user who opted out: both can quote what they asked."""
    return None if opted_out.get() else item


# sentry-manual: drop-opted-out, no-raw-user, no-frame-variables
sentry_sdk.init(
    dsn=os.environ.get("SENTRY_DSN"),
    integrations=[LoggingIntegration(level=logging.WARNING)],
    traces_sampler=sample_trace,
    before_send=drop_if_opted_out,
    before_send_log=drop_if_opted_out,
    ignore_spans=[{"attributes": {"url.path": "/healthz"}}],
    data_collection={"user_info": False, "stack_frame_variables": False},
)
