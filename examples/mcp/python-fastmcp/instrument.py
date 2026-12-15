import os

import sentry_sdk


def configure(server_url: str | None = None) -> None:
    sentry_sdk.init(
        dsn=os.environ.get("SENTRY_DSN"),
        traces_sample_rate=1.0,
        trace_propagation_targets=[server_url] if server_url else [],  # sentry-manual: cli-trace
        # sentry-manual: private-lookup
        data_collection={
            "mcp": {"inputs": False, "outputs": True},
            "http_bodies": [],
            "stack_frame_variables": False,
        },
    )


# sentry-manual: mcp-tool-error
def mark_tool_error() -> None:
    """MCP can return a failed result over a successful HTTP request."""
    span = sentry_sdk.get_current_span()
    if span and span.get_attributes().get("sentry.op") in {"mcp.server", "gen_ai.execute_tool"}:
        span.status = "error"
        span.set_attribute("error.type", "tool_error")
