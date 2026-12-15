import json
import os
import sys

import sentry_sdk
from sentry_sdk.integrations.logging import LoggingIntegration


# sentry-manual: private-notes, langchain-messages
def prepare_span(span, hint):
    attrs = span["attributes"]
    if sys.argv[1] != "public-article":
        attrs.pop("gen_ai.tool.call.result", None)
        # The tool response is also an input to the second chat call.
        for key in ("gen_ai.request.messages", "gen_ai.input.messages"):
            if key in attrs:
                messages = json.loads(attrs[key])
                attrs[key] = json.dumps([m for m in messages if m["role"] != "tool"])

    # LangChain still uses the old Sentry fields for chat messages.
    # sentry-manual: langchain-messages
    if attrs.get("gen_ai.operation.name") == "chat":
        if "gen_ai.request.messages" in attrs:
            attrs["gen_ai.input.messages"] = attrs.pop("gen_ai.request.messages")
        if attrs.get("gen_ai.response.text"):
            attrs["gen_ai.output.messages"] = json.dumps(
                [{"role": "assistant", "content": attrs.pop("gen_ai.response.text")}]
            )
    return span


sentry_sdk.init(
    dsn=os.environ.get("SENTRY_DSN"),
    traces_sample_rate=1.0,
    integrations=[LoggingIntegration()],
    before_send_span=prepare_span,  # sentry-manual: private-notes, langchain-messages
)
