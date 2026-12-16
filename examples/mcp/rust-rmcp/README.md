# Trace a shipment with rmcp in Rust

## What it is

A [JavaScript agent](../../../tools/checker/mcp-client/) calls a Rust rmcp 3.15.0 server over Streamable HTTP. A single trace follows the request from the agent through each tool to the server and back.

### How tracing works

- **Automatic** — Sentry’s Vercel AI integration traces the [shared JavaScript agent](../../../tools/checker/mcp-client/client.ts), its model calls and its client tools.
- **App code** — The [Rust handler](src/main.rs) reads the incoming trace headers and starts an `mcp.server` transaction for each tool call. Both the handler and the [client hook](../../../tools/checker/mcp-client/instrument.mjs) mark returned tool errors even when HTTP succeeds.
- **Delivery** — The Node and Rust SDKs send their spans separately to the same destination. Offline checks use Sentry Local. Live checks forward both sides to the same Sentry project.

## Scenarios

After setup, run any one of these from the repository root.

| Scenario | What to look for | Offline command |
| --- | --- | --- |
| `call-tools` | Look up order 1042, then track PKG-42. Expect two server spans under the corresponding client tools and an answer naming Toronto. | `pnpm --dir tools/checker check mcp/rust-rmcp --scenario call-tools` |
| `tool-failure` | Request order 0000. The server returns an MCP error. Both tool spans should show failure and the agent should answer. | `pnpm --dir tools/checker check mcp/rust-rmcp --scenario tool-failure` |

## Entry points

The [scenario launcher](../../../tools/checker/mcp-client/scenario.ts) starts the [server](src/main.rs) on a free loopback port, reads its `/mcp` URL and runs the shared agent. The server advertises `getOrder` and `trackPackage`. It exits when the launcher closes stdin.

## Driving it

Use stable Rust with Cargo (tested with 1.100), Node 24 and pnpm 12. The offline check needs no credentials.

```sh
pnpm --dir tools/checker install --frozen-lockfile
pnpm --dir tools/checker/mcp-client install --frozen-lockfile
(cd examples/mcp/rust-rmcp && cargo build --locked)
pnpm --dir tools/checker run doctor mcp/rust-rmcp
pnpm --dir tools/checker check mcp/rust-rmcp
```

Expect 2 passing scenarios including the known gaps below. Inspect `runs/examples/mcp/rust-rmcp/<scenario>/results.json`. The checker compares the application's own record of each action with the trace.

For a paid run, sign in to the Sentry CLI and the team's 1Password account, or supply the three credentials described in the [live guide](../../../docs/system/checker.md#3-live-mode). Use the dedicated `mcp-rust-rmcp` project.

```sh
pnpm --dir tools/checker live mcp/rust-rmcp --max-cost 0.03
```

Open the printed trace links and compare the calls with the scenario table. The live check also verifies storage and token totals against the provider.

## Gaps

The server manually continues each incoming trace and marks returned errors (`mcp-request`). The shared client records a function ID on the agent but omits agent names (`no-agent-name`). Hosted Sentry must find the agent by function ID. Filtering child calls by caller is still incomplete. See the [instrumentation ledger](sentry-manual.yaml).

## Gotchas

Build the server before running the checks. Both processes send envelopes to Sentry Local offline. Only the client needs the model key. Order and package identifiers are synthetic and may appear in client spans.

## Last live run

15 December 2026, [verified code](https://github.com/getsentry/sentry-agent-tracing-examples/commit/9550048e254e54bea68e0af1f3f319b895c73d6b). sentry 0.49.6, rmcp 3.15.0 and @sentry/node 11.26.0. An independent run passed 2 of 2 live scenarios with the known gaps above. OpenRouter cost $0.000313.

| Scenario | Hosted Sentry | Spans stored | Model calls |
| --- | --- | --- | --- |
| `call-tools` | [trace 1](https://sentry-developer-experience.sentry.io/explore/traces/trace/37ba26c55acb4b97b3d098a5dd6b1fc2/) | 16 | 3 |
| `tool-failure` | [trace 1](https://sentry-developer-experience.sentry.io/explore/traces/trace/66e779ddf4664a8db25e848745126d5a/) | 11 | 2 |

The server received the client trace on all three tool calls. Both ends marked the missing order as a tool error.
