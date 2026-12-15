"""Run a local FastMCP service and a separate order-tracking client."""

import asyncio
import socket
import sys

import sentry_sdk  # sentry-manual: flush-on-exit
import uvicorn
from fastmcp import FastMCP
from fastmcp.tools import ToolResult

from instrument import configure, mark_tool_error  # sentry-manual: cli-trace, private-lookup, mcp-tool-error


def lookup(lookupKey: str, text: str) -> ToolResult:
    if lookupKey != "demo-known-7R4":
        mark_tool_error()  # sentry-manual: mcp-tool-error
        return ToolResult(content="Order not found", is_error=True)
    return ToolResult(content=text)


def order_server() -> FastMCP:
    orders = FastMCP("orders")

    @orders.tool
    def getOrder(lookupKey: str) -> ToolResult:
        """Check whether the customer's order has shipped."""
        return lookup(lookupKey, "Shipped")

    @orders.tool
    def trackPackage(lookupKey: str) -> ToolResult:
        """Find the location of the customer's shipment."""
        return lookup(lookupKey, "Toronto sorting centre")

    return orders


async def run(scenario: str) -> int:
    if scenario not in ("call-tools", "tool-failure"):
        raise ValueError("Choose call-tools or tool-failure")
    configure()  # sentry-manual: cli-trace, private-lookup
    app = order_server().http_app(path="/mcp", stateless_http=True, json_response=True)
    server = uvicorn.Server(uvicorn.Config(app, log_level="warning"))
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        # Sentry skips trace headers for the DSN host (127.0.0.1 in the checker), regardless of port.
        url = f"http://localhost:{sock.getsockname()[1]}/mcp"
        task = asyncio.create_task(server.serve(sockets=[sock]))
        try:
            while not server.started:
                if task.done():
                    raise RuntimeError("FastMCP did not start")
                await asyncio.sleep(0.01)
            client = await asyncio.create_subprocess_exec(sys.executable, "client.py", scenario, url)
            return await client.wait()
        finally:
            server.should_exit = True
            await task
            sentry_sdk.flush()  # sentry-manual: flush-on-exit


if __name__ == "__main__":
    sys.exit(asyncio.run(run(sys.argv[1])))
