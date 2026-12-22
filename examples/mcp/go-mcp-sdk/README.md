# Trace a shipment with the Go MCP SDK

[All examples](../../../README.md#choose-an-example) · [How tracing works](#how-tracing-works) · [Run it](#driving-it)

## What it is

An agent asks a Go MCP server where order 1042 is. The server's `getOrder` tool returns tracking ID `PKG-42`, its `trackPackage` tool returns "PKG-42 reached Toronto", and the agent answers with the location. In Sentry, one trace runs from the agent through each client tool call to an `mcp.server` transaction in the Go process. The lesson is that hand-off. sentry-go does not trace incoming MCP calls on its own, so [main.go](main.go) continues the trace from the request headers.

The agent is the repository's [shared JavaScript MCP client](../../../tools/checker/mcp-client/), which the [Rust example](../rust-rmcp/) also uses. Only the Go server lives in this folder. The server runs Go MCP SDK v1.9.1 over Streamable HTTP.

[Run it locally](#driving-it) with Go 1.27.5, Node 24 and pnpm 12. No accounts, keys or Docker required.

### How tracing works

**Automatic tracing in the JavaScript client**

The shared client uses the Vercel AI integration in `@sentry/node` 11.26.0.

- The agent run, each model call and each client tool call.
- Tool names, inputs and results, with default content settings. The synthetic order and tracking IDs appear in client spans.

**What the [Go server](main.go) adds**

- The `traced` wrapper reads `sentry-trace` and `baggage` from the incoming request and starts an `mcp.server` transaction named `tools/call <tool>`. It sets `mcp.method.name` and `gen_ai.tool.name` and records no tool arguments or results.
- When a lookup fails, `traced` sets an internal error status and `error.type` to `tool_error`, because the HTTP request still succeeds.
- `sentry.Init` with `TracesSampleRate: 1.0` and `defer sentry.Flush` are the standard Go setup.

The shared client adds its own lines for the CLI span, the conversation ID, the function ID, trace headers sent only to the server, a tool error hook and the flush on exit.

To trace your own Go MCP server, copy the `traced` wrapper and the `sentry.Init` call. Keep your own sampling rate. The demo sets `TracesSampleRate: 1.0` to capture every request. The rest of `main()` exists for the checks. It listens on a random loopback port, prints its URL and exits when stdin closes, so the [scenario launcher](../../../tools/checker/mcp-client/scenario.ts) can manage it.

## Scenarios

Run each command from the repository root after the [setup in Driving it](#driving-it). Each plays one turn with a scripted model, the shared client, this server and [Sentry Local](https://cli.sentry.dev/commands/local/).

| Scenario | What it plays | Command |
| --- | --- | --- |
| `call-tools` | Looks up order 1042, then tracks PKG-42. Expect two server spans under the matching client tools and an answer naming Toronto. | `pnpm --dir tools/checker check mcp/go-mcp-sdk --scenario call-tools` |
| `tool-failure` | Requests order 0000. The server returns an MCP error. Both tool spans show failure and the agent still answers. | `pnpm --dir tools/checker check mcp/go-mcp-sdk --scenario tool-failure` |

## Entry points

The [scenario launcher](../../../tools/checker/mcp-client/scenario.ts) starts the [server](main.go) on a free loopback port, reads its `/mcp` URL and runs the shared agent. The server advertises `getOrder` and `trackPackage`. It exits when the launcher closes stdin.

## Driving it

### Check it offline

From a fresh clone, run these commands at the repository root. The third line builds the server binary that the scenarios start.

```sh
pnpm --dir tools/checker install --frozen-lockfile
pnpm --dir tools/checker/mcp-client install --frozen-lockfile
(cd examples/mcp/go-mcp-sdk && go mod download && go build .)
pnpm --dir tools/checker run doctor mcp/go-mcp-sdk
pnpm --dir tools/checker check mcp/go-mcp-sdk
```

The last command runs both scenarios. Expect `PASS` for each. Inspect `runs/examples/mcp/go-mcp-sdk/<scenario>/results.json`. The checker compares the app's own record of each action with the trace.

### What to look for in the trace

- `call-tools` has three model calls. Each of the two client tool spans has an `mcp.server` span from the Go process under it, named `tools/call getOrder` and `tools/call trackPackage`.
- `tool-failure` has two model calls and one tool call. Both the client tool span and the server's `tools/call getOrder` show error status and `error.type = tool_error`, though HTTP succeeded.

## Setup notes

Build the server before running the checks. Both processes send envelopes to Sentry Local offline. Only the client needs the model key. Order and package identifiers are synthetic and may appear in client spans.

## Run it for real

To send traces to your own Sentry project, export `SENTRY_DSN` and `OPENROUTER_API_KEY`. [.env.example](.env.example) lists them with the optional `OPENROUTER_MODEL` and `MODEL_BASE_URL`. These runs make paid model calls. After the install and build above, run one scenario from `examples/mcp/go-mcp-sdk`.

```sh
cd examples/mcp/go-mcp-sdk
node ../../../tools/checker/mcp-client/scenario.ts call-tools ./go-mcp-sdk
node ../../../tools/checker/mcp-client/scenario.ts tool-failure ./go-mcp-sdk
```

The launcher passes only `SENTRY_DSN` to the server and keeps the model key in the client. To point the shared client at a server you already run, follow [Connect your own local server](../../../tools/checker/mcp-client/README.md#connect-your-own-local-server).
