# Track a shipment with the AI SDK and an MCP server

## What it is

Ask “Where is my package?” in a command-line app. A JavaScript AI SDK agent calls a local order service over Streamable HTTP. This example shows both ends of each MCP call in one Sentry trace while keeping the customer's lookup key out of the model and Sentry.

### How tracing works

- **Automatic** — Sentry’s Node SDK traces the Vercel AI agent, model calls and client tools. Its MCP integration traces [server calls](scenario.ts) and recognizes failed tool results.
- **App code** — The [client](client.ts) starts the command trace and sets the conversation ID. The [SDK configuration](instrument.mjs) limits trace headers to the MCP server, hides tool inputs and marks returned errors on client tool spans.
- **Delivery** — Both processes send spans through the Node SDK. The trace headers connect each server call to the client tool that made it.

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

Look for a `PASS` summary covering both scenarios and open the traces in **Sentry → Explore → Traces**. Each `cli` trace starts one `invoke_agent order-tracker` run. The live check requires Sentry to identify that agent.

- `call-tools` has three model calls. Expand both `execute_tool` spans to see the matching `mcp.server` spans and their results, “Shipped” and “Toronto sorting centre”.
- `tool-failure` has two model calls and one tool call. Both sides of `getOrder` show error status and `error.type = tool_error` even though HTTP succeeded.

The checker searches the entire capture for both synthetic lookup keys. [The Sentry setup](instrument.mjs) disables MCP inputs **and HTTP bodies**. Disabling MCP inputs alone still exposed the key in `http.request.body.data`. The CLI adds the key only while calling the server, so it never enters the model conversation.

## Gaps

- [The client](client.ts) sets `telemetry.functionId` to `order-tracker`. The SDK sends `gen_ai.function_id` only on the agent span and leaves `gen_ai.agent.name` empty, so both raw name checks remain expected failures.
- The SDK also sends the older `mcp.request.id`, `mcp.tool.name` and `mcp.tool.result.*` fields.
- The AI SDK treats an MCP error result as a normal return. The [span hook](instrument.mjs) marks that client tool span as failed. The server does this automatically.

See [the ledger](sentry-manual.yaml) for the checks and workarounds.

## Gotchas

Load [the Sentry setup](instrument.mjs) with `node --import` before importing either SDK. MCP SDK v1 uses the initialization handshake, so [the client](client.ts) skips the newer protocol discovery request. A live run can take several minutes while Sentry indexes the trace.

## Last live run

On 2026-12-15 the [explicit function ID change](https://github.com/getsentry/sentry-agent-tracing-examples/commit/62a647e880145af2ec612c37bd315b9431ef982b) passed all 2 live scenarios with `@sentry/node` 11.27.0. Sentry identified the order tracker by function ID in both traces. Model and tool spans still lacked the ID. OpenRouter charged $0.000373.

- [call-tools](https://sentry-developer-experience.sentry.io/explore/traces/trace/43a9e555281847f9ad3d735e52f9fce3/) (28 spans)
- [tool-failure](https://sentry-developer-experience.sentry.io/explore/traces/trace/192829622f584787aa3a0b571fff0980/) (22 spans)

### Previous independent run

An independent run on 2026-12-15 UTC at [`2662493`](https://github.com/getsentry/sentry-agent-tracing-examples/commit/266249377761922fadba1b5729b36f1112756f7c) with `@sentry/node` 11.27.0 returned **PASS+NOTES**. Sentry stored all 50 captured spans. OpenRouter charged $0.000464.

- [call-tools](https://sentry-developer-experience.sentry.io/explore/traces/trace/d429b0f7bb234e2991d8fb2134ae7b28/) (28 spans)
- [tool-failure](https://sentry-developer-experience.sentry.io/explore/traces/trace/d381619527814b17851b6a2a2554a317/) (22 spans)
