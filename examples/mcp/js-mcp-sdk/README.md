# Track a shipment with the AI SDK and an MCP server

[All examples](../../../README.md#choose-an-example) · [How tracing works](#how-tracing-works) · [Run it](#driving-it)

## What it is

A customer types "Where is my package?" into a command-line app. A Vercel AI SDK agent calls `getOrder` and then `trackPackage` on a local MCP order service over Streamable HTTP, then answers that the package is at the Toronto sorting centre. In Sentry, one trace holds the agent run, each client tool call and the matching `mcp.server` span from the order service. The customer's private lookup key reaches the server but never the model or Sentry.

[Run it locally](#driving-it) with Node 24 or later and [pnpm](https://pnpm.io/). No accounts, keys or Docker required.

### How tracing works

Both processes load the same [Sentry setup](instrument.mjs) with `node --import` before any other import. `@sentry/node` 11.27.0 then records these without extra code:

- The agent run, each model call and each client tool call, through its Vercel AI integration.
- One `mcp.server` span for each tool call that reaches the [order service](scenario.ts), through its MCP integration. A result with `isError: true` marks that span as failed.
- Prompts, replies, tool inputs and tool results. Both integrations record content by default.

The app also handles the following steps.

- [client.ts](client.ts) wraps the run in a `cli` span, sets a fresh conversation ID, passes the agent ID as `telemetry.functionId` and waits for Sentry to send before it exits.
- [instrument.mjs](instrument.mjs) sends trace headers only to the MCP server URL, not to the model API.
- [instrument.mjs](instrument.mjs) turns off tool inputs on client tool spans, MCP inputs and HTTP bodies. Turning off MCP inputs alone still left the key in `http.request.body.data`.
- An `onSpanEnd` hook in [instrument.mjs](instrument.mjs) marks a client tool span as failed when the MCP result has `isError: true`.

Use [the tracing setup](instrument.mjs) and the lines marked `sentry-manual:` in [the client](client.ts). Keep your own sampling policy. The demo sets `tracesSampleRate: 1` to capture every request.

The client adds the lookup key only inside the tool call, so it never enters the conversation. Its `prepareStep` forces `getOrder` first and `trackPackage` second. Drop that if your model may choose tools freely. Some code exists only for the checks, and you can leave it out:

- The `CHECKER_EVIDENCE_FILE` block and the result checks that throw in `client.ts`.
- [scenario.ts](scenario.ts), which starts a throwaway order service on a free loopback port and runs the client against it. Your own MCP server takes its place.

## Scenarios

Run each command from the repository root after the [setup in Driving it](#driving-it). Each plays one turn with a scripted model, a real client and server, and [Sentry Local](https://cli.sentry.dev/commands/local/).

| Scenario | What it plays | Command |
| --- | --- | --- |
| `call-tools` | Looks up a shipped order, then tracks it to the Toronto sorting centre. | `pnpm --dir tools/checker check mcp/js-mcp-sdk --scenario call-tools` |
| `tool-failure` | Uses an unknown key. The server returns `isError: true` and the agent says it couldn't find the order. | `pnpm --dir tools/checker check mcp/js-mcp-sdk --scenario tool-failure` |

## Entry points

[The CLI](client.ts) calls `getOrder` and, for a shipped order, `trackPackage` on `POST /mcp`. [The scenario](scenario.ts) starts the service on a free loopback port, runs the CLI in a separate process and closes the service.

## Driving it

### Check it offline

From a fresh clone, run these commands at the repository root. They match the [quickstart in the root README](../../../README.md#run-a-check-without-credentials).

```sh
pnpm --dir tools/checker install --frozen-lockfile
pnpm --dir examples/mcp/js-mcp-sdk install --frozen-lockfile
pnpm --dir tools/checker check mcp/js-mcp-sdk
```

The last command runs both scenarios. Expect `PASS` for each. `runs/examples/mcp/js-mcp-sdk/summary.json` holds the overall result. Each scenario folder under `runs/examples/mcp/js-mcp-sdk/` holds `results.json` and `capture.ndjson`, which is everything the SDK sent. If a result surprises you, run `pnpm --dir tools/checker run doctor mcp/js-mcp-sdk` first.

### What to look for in the trace

Each `cli` trace starts one `invoke_agent order-tracker` run.

- `call-tools` has three model calls. Expand both `execute_tool` spans to see the matching `mcp.server` spans and their results, "Shipped" and "Toronto sorting centre".
- `tool-failure` has two model calls and one tool call. Both sides of `getOrder` show error status and `error.type = tool_error` even though HTTP succeeded.
- Neither synthetic lookup key, `demo-known-7R4` or `demo-missing-4P2`, appears anywhere. The checker searches the whole capture for both.

## Setup notes

Load [the Sentry setup](instrument.mjs) with `node --import` before importing either SDK. MCP SDK v1 uses the initialization handshake, so [the client](client.ts) skips the newer protocol discovery request. A live run can take several minutes while Sentry indexes the trace.

## Run it for real

To send traces to your own Sentry project, export `SENTRY_DSN` and `OPENROUTER_API_KEY`. [.env.example](.env.example) lists them with the optional `OPENROUTER_MODEL` and `MODEL_BASE_URL`. These runs make paid model calls. After the install above, run one scenario from `examples/mcp/js-mcp-sdk`.

```sh
cd examples/mcp/js-mcp-sdk
pnpm scenario call-tools
pnpm scenario tool-failure
```

Each run starts the order service, prints the agent's answer and exits.
