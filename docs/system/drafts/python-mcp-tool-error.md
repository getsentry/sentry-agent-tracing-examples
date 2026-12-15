# MCP server marks failed tool results as successful

> [Already reported in sentry-python#7890](https://github.com/getsentry/sentry-python/issues/7890). Keep this reproduction with the existing report.

---

FastMCP returns `isError: true` when the order is missing. The client sees the failure, but Sentry shows `tools/call getOrder` as successful, with the result “Order not found”.

Mark the `mcp.server` span as failed with `error.type = "tool_error"` when the tool returns an error. The [Python integration](https://github.com/getsentry/sentry-python/blob/3.1.0/sentry_sdk/integrations/mcp.py#L234-L263) reads the result content and skips the error flag.

<details>
<summary>Reproduce on Python 3.14 with Sentry Local</summary>

Run [Sentry Local](https://cli.sentry.dev/commands/local/) on a free port.

```sh
sentry local serve --host 127.0.0.1 --port 8969 --format json --attributes
```

In a clean environment in another terminal, run this script. It calls the server in memory and needs no model or API key.

```sh
unset SENTRY_SPOTLIGHT
export SENTRY_DSN=http://public@127.0.0.1:8969/1
python -m pip install sentry-sdk==3.1.0 fastmcp==4.2.9 mcp==2.3.0
python - <<'PY'
import asyncio
import os

import sentry_sdk
from fastmcp import Client, FastMCP
from fastmcp.tools import ToolResult

sentry_sdk.init(dsn=os.environ["SENTRY_DSN"], traces_sample_rate=1.0)
orders = FastMCP("orders")


@orders.tool
def getOrder() -> ToolResult:
    return ToolResult(content="Order not found", is_error=True)


async def run():
    async with Client(orders) as client:
        result = await client.call_tool("getOrder", {}, raise_on_error=False)
        print("is_error:", result.is_error)


asyncio.run(run())
sentry_sdk.flush()
PY
```

The client prints `is_error: True`. The server span has status `ok` and no `error.type`.

</details>
