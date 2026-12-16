# Trace a shipment with the Rust rmcp

## What it is

A [JavaScript agent](../../../tools/checker/mcp-client/) calls a Rust rmcp 3.15.0 server over Streamable HTTP. A single trace follows the request from the agent through each tool to the server and back.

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

Pending independent verification.
