# MCP reference client

This command-line agent asks a local order service about a package. The [Go MCP SDK](../../../examples/mcp/go-mcp-sdk/) and [Rust rmcp](../../../examples/mcp/rust-rmcp/) examples use this client to check that a trace crosses a language boundary over Streamable HTTP.

## Try both scenarios offline

Use Node 24 and pnpm 12. From the repo root, run

```sh
pnpm --dir tools/checker install --frozen-lockfile
pnpm --dir tools/checker/mcp-client install --frozen-lockfile
pnpm --dir tools/checker/mcp-client test
```

The test starts a local MCP server with the official TypeScript SDK and runs the client in a separate process. The checker supplies scripted model replies. [Sentry Local](https://cli.sentry.dev/commands/local/) receives the client's envelopes in a temporary session. No credentials or global CLI install are needed.

For each tool request the test follows the incoming `sentry-trace` header back to the named client tool span and the CLI root. It also checks that the model gets the tool result and that each model call has a span.

## Use the client in a server example

Declare `mcp-client: shared` in the manifest and use the [scenario launcher](scenario.ts). It starts the server with a DSN, reads its loopback URL from stdout, runs the agent and closes the server’s stdin when the client exits. The agent writes hashes of the question and final answer plus the observed tool names and success or failure to the checker’s evidence file. Only the client receives the model key.

## Connect your own local server

Set `OPENROUTER_API_KEY` and `SENTRY_DSN` for the example. These commands make paid model calls and send traces. The checker can override the model endpoint with `MODEL_BASE_URL`.

```sh
pnpm --dir tools/checker/mcp-client scenario call-tools http://127.0.0.1:3000/mcp
pnpm --dir tools/checker/mcp-client scenario tool-failure http://127.0.0.1:3000/mcp
```

| Scenario | Calls | Expected server reply |
| --- | --- | --- |
| `call-tools` | `getOrder({orderId: "1042"})` then `trackPackage({trackingId})` | The first reply supplies a tracking ID. The second places it in Toronto. |
| `tool-failure` | `getOrder({orderId: "0000"})` | A tool result with `isError: true` and an explanation. |

The agent uses only the tools listed for the scenario. It exits unsuccessfully if it misses a call, gets an unexpected error or success, returns no answer or omits Toronto on a successful lookup.

## What each example still checks

With AI SDK 7.1.4 and Sentry Node 11.26.0 the client records named tool spans automatically. A missing order returns an MCP error without throwing. The SDK gives that tool span status `ok`, so a [Sentry hook](instrument.mjs) marks it as failed with `error.type: "tool_error"`. The test checks that the model still gets the explanation and that successful lookups stay successful.

The test checks propagation up to the server's HTTP request. Each example must also verify the server's own spans and their parentage against the [MCP contract](../../../docs/system/contracts.md#mcp-an-agent-calling-its-own-mcp-server). The [manual setup](sentry-manual.yaml) lists the client code shared by those examples.
