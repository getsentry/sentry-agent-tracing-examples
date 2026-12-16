# Track a shipment with OpenAI Agents and FastMCP

## What it is

Ask “Where is my package?” in a command-line app. A Python OpenAI Agents client calls a local FastMCP order service over Streamable HTTP. This example shows both ends of each MCP call in one Sentry trace while keeping the customer's lookup key out of the model and Sentry.

### How tracing works

- **Automatic** — Sentry’s Python SDK traces the [OpenAI Agents client](client.py) and [FastMCP server](scenario.py). Each server tool runs under its client tool span.
- **App code** — The client starts the command trace and sets the conversation ID. The [shared setup](instrument.py) suppresses sensitive inputs and provides a helper that both sides call when a tool returns an error over HTTP 200.
- **Delivery** — Both processes send spans through the Python SDK and flush before exit. Trace headers connect the two halves of each call.

## Scenarios

Run these commands at the repository root after the install below. Each plays one turn with a scripted model, a real client and server, and Sentry Local.

- `pnpm --dir tools/checker run check mcp/python-fastmcp --scenario call-tools` looks up a shipped order, then tracks it to the Toronto sorting centre.
- `pnpm --dir tools/checker run check mcp/python-fastmcp --scenario tool-failure` uses an unknown key. The server returns `isError: true` and the agent explains that it couldn't find the order.

## Entry points

[The CLI](client.py) calls `getOrder` and, for a shipped order, `trackPackage` on `POST /mcp`. [The scenario](scenario.py) starts the service on a free loopback port, runs the CLI in a separate process and closes the service.

## Driving it

Use [uv](https://docs.astral.sh/uv/), Python 3.13 or later, Node 24 or later and [pnpm](https://pnpm.io/). The local run needs no keys.

```sh
pnpm --dir tools/checker install --frozen-lockfile
uv --directory examples/mcp/python-fastmcp sync --frozen
pnpm --dir tools/checker run check mcp/python-fastmcp
```

For a real model and Sentry, the [live command](../../../docs/system/checker.md#3-live-mode) fetches credentials for OpenRouter and the `mcp-python-fastmcp` project. The order service stays local.

```sh
pnpm --dir tools/checker run live mcp/python-fastmcp --max-cost 0.75
```

Look for a `PASS` summary covering both scenarios and open the traces in **Sentry → Explore → Traces**. Each `cli` trace starts one agent run.

- `call-tools` has three model calls. Expand both `execute_tool` spans to see matching `mcp.server` spans and their results, “Shipped” and “Toronto sorting centre”.
- `tool-failure` has two model calls and one tool call. Both sides of `getOrder` show error status and `error.type = tool_error` even though HTTP succeeded.

The checker searches the entire capture for both synthetic lookup keys. [The Sentry setup](instrument.py) turns off recording of MCP inputs, HTTP bodies and local variables in stack traces. The CLI adds the key only while calling the server, so it never enters the model conversation.

## Gaps

- The transcript check expects `gen_ai.input.messages`. [The Python SDK uses the earlier field](https://github.com/getsentry/sentry-python/issues/8426), so that check is an expected failure. The SDK also sends the older `gen_ai.response.*` and `mcp.request.id` fields.
- A [returned MCP failure](../../../docs/system/drafts/python-mcp-tool-error.md) leaves the server span marked successful. [The helper](instrument.py) marks the active tool span as failed on each side when the result signals an error.

See [the ledger](sentry-manual.yaml) for the checks and workarounds.

## Gotchas

Initialize Sentry **before** constructing the FastMCP server or the tool spans are missing. The Python SDK suppresses trace headers to the Sentry DSN's host regardless of port. The checker uses `127.0.0.1` for Sentry, so the client reaches the same machine through `localhost`. A live run can take several minutes while Sentry indexes the trace.

## Last live run

An independent run on 2026-12-15 UTC at [`bb5e91d`](https://github.com/getsentry/sentry-agent-tracing-examples/commit/bb5e91dc7bd845c3c888c58e2c86f69aea770c1d) with `sentry-sdk` 3.1.0 returned **PASS+NOTES**. Sentry stored all 52 captured spans. OpenRouter charged $0.000360.

- [call-tools](https://sentry-developer-experience.sentry.io/explore/traces/trace/4b9669e5801547b1ab63c43813b939ad/) (32 spans)
- [tool-failure](https://sentry-developer-experience.sentry.io/explore/traces/trace/205a249e3b524b1caa33a0e93d7f077f/) (20 spans)
