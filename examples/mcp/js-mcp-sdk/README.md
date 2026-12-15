# Track a shipment with the AI SDK and an MCP server

## What it is

Ask “Where is my package?” in a command-line app. A JavaScript AI SDK agent calls a local order service over Streamable HTTP. This example shows both ends of each MCP call in one Sentry trace while keeping the customer's lookup key out of the model and Sentry.

## Scenarios

Run these commands at the repository root after the install below. Each plays one turn with a scripted model, a real client and server, and Sentry Local.

- `pnpm --dir tools/checker run check mcp/js-mcp-sdk --scenario call-tools` looks up a shipped order, then tracks it to the Toronto sorting centre.
- `pnpm --dir tools/checker run check mcp/js-mcp-sdk --scenario tool-failure` uses an unknown key. The server returns `isError: true` and the agent explains that it couldn't find the order.

## Entry points

[The CLI](client.ts) calls `getOrder` and, for a shipped order, `trackPackage` on `POST /mcp`. [The scenario](scenario.ts) starts the service on a free loopback port, runs the CLI in a separate process and closes the service.

## Driving it

Use Node 24 or later and [pnpm](https://pnpm.io/). The local run needs no keys.

```sh
pnpm --dir tools/checker install --frozen-lockfile
pnpm --dir examples/mcp/js-mcp-sdk install --frozen-lockfile
pnpm --dir tools/checker run check mcp/js-mcp-sdk
```

For a real model and Sentry, the [live command](../../../docs/system/checker.md#3-live-mode) fetches credentials for OpenRouter and the `mcp-js-mcp-sdk` project. The order service stays local.

```sh
pnpm --dir tools/checker run live mcp/js-mcp-sdk --max-cost 0.75
```

Look for a `PASS` summary covering both scenarios and open the traces in **Sentry → Explore → Traces**. Each `cli` trace starts one agent run.

- `call-tools` has three model calls. Expand both `execute_tool` spans to see the matching `mcp.server` spans and their results, “Shipped” and “Toronto sorting centre”.
- `tool-failure` has two model calls and one tool call. Both sides of `getOrder` show error status and `error.type = tool_error` even though HTTP succeeded.

The checker searches the entire capture for both synthetic lookup keys. [The Sentry setup](instrument.mjs) disables MCP inputs **and HTTP bodies**. Disabling MCP inputs alone still exposed the key in `http.request.body.data`. The CLI adds the key only while calling the server, so it never enters the model conversation.

## Gaps

- The AI SDK's `ToolLoopAgent.id` does not populate `gen_ai.agent.name`. The name checks for the agent and its children are expected failures. The SDK also sends the older `mcp.request.id`, `mcp.tool.name` and `mcp.tool.result.*` fields.
- The AI SDK treats an MCP error result as a normal return. The [span hook](instrument.mjs) marks that client tool span as failed. The server does this automatically.

See [the ledger](sentry-manual.yaml) for the checks and workarounds.

## Gotchas

Load [the Sentry setup](instrument.mjs) with `node --import` before importing either SDK. MCP SDK v1 uses the initialization handshake, so [the client](client.ts) skips the newer protocol discovery request. A live run can take several minutes while Sentry indexes the trace.

## Last live run

On 2026-12-14 the author ran this working tree with `@sentry/node` 11.27.0. Both scenarios passed. OpenRouter charged $0.000437 and Sentry stored all 50 spans.

- [`call-tools` · 28 spans](https://sentry-developer-experience.sentry.io/explore/traces/trace/5d86fa0a46f7429eaae678438516205e/)
- [`tool-failure` · 22 spans](https://sentry-developer-experience.sentry.io/explore/traces/trace/3c308e6d62854361805e38c56949b0f4/)
