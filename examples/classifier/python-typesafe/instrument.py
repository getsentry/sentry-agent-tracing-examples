import os

import sentry_sdk
from sentry_sdk.integrations.logging import LoggingIntegration
from sentry_sdk.integrations.typesafe import TypeSafeIntegration  # sentry-manual: typesafe-integration

from redact import redact_event, redact_span

# sentry-manual: typesafe-integration, no-raw-email, pii-redaction
sentry_sdk.init(
    dsn=os.environ.get("SENTRY_DSN"),
    traces_sample_rate=1.0,
    integrations=[LoggingIntegration(), TypeSafeIntegration()],
    data_collection={"http_bodies": [], "stack_frame_variables": False},
    before_send_span=None if os.environ.get("REDACT") == "off" else redact_span,
    before_send=redact_event,
    before_send_log=redact_event,
)
