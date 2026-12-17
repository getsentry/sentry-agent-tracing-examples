# Trace a shipment with rmcp in Rust

[All examples](../../../README.md#choose-an-example) · [How tracing works](#how-tracing-works) · [Known gaps](#gaps)

## What it is

An agent asks a Rust rmcp server where order 1042 is. The server's `getOrder` tool returns tracking ID `PKG-42`, its `trackPackage` tool returns "PKG-42 reached Toronto", and the agent answers with the location. In Sentry, one trace runs from the agent through each client tool call to an `mcp.server` transaction in the Rust process. The lesson is that hand-off. The `sentry` crate does not trace incoming MCP calls on its own, so [src/main.rs](src/main.rs) continues the trace from the request headers.

The agent is the repository's [shared JavaScript MCP client](../../../tools/checker/mcp-client/), which the [Go example](../go-mcp-sdk/) also uses. Only the Rust server lives in this folder. The server runs rmcp 3.15.0 over Streamable HTTP.

[Run it locally](#driving-it) with stable Rust with Cargo (tested with 1.100), Node 24 and pnpm 12. No accounts, keys or Docker required.

### How tracing works

`@sentry/node` 11.26.0 in the shared client records these without extra code, through its Vercel AI integration:

- The agent run, each model call and each client tool call.
- Tool names, inputs and results, with default content settings. The synthetic order and tracking IDs appear in client spans.

[src/main.rs](src/main.rs) adds the server side. Its lines carry a `sentry-manual: mcp-request` comment, listed in [sentry-manual.yaml](sentry-manual.yaml).

- The `traced` function reads the incoming request headers through rmcp's `Extension<Parts>` and starts an `mcp.server` transaction named `tools/call <tool>` with `TransactionContext::continue_from_headers`. It sets `mcp.method.name` and `gen_ai.tool.name` and records no tool arguments or results.
- When a lookup fails, `traced` sets an internal error status and `error.type` to `tool_error`, because the HTTP request still succeeds.
- The demo calls `sentry::init` with `traces_sample_rate(1.0)` to capture every request. Keep your own sampling rate when adapting it.

The shared client adds its own lines for the CLI span, the conversation ID, the function ID, trace headers sent only to the server, a tool error hook and the flush on exit. [Its list](../../../tools/checker/mcp-client/sentry-manual.yaml) gives each reason.

To trace your own rmcp server, copy the `traced` function, the `Extension<Parts>` argument on each tool and the `sentry::init` call. The rest of `main()` exists for the checks. It listens on a random loopback port, prints its URL and exits when stdin closes, so the [scenario launcher](../../../tools/checker/mcp-client/scenario.ts) can manage it.

## Scenarios

Run each command from the repository root after the [setup in Driving it](#driving-it). Each plays one turn with a scripted model, the shared client, this server and [Sentry Local](https://cli.sentry.dev/commands/local/).

| Scenario | What it plays | Command |
| --- | --- | --- |
| `call-tools` | Looks up order 1042, then tracks PKG-42. Expect two server spans under the matching client tools and an answer naming Toronto. | `pnpm --dir tools/checker check mcp/rust-rmcp --scenario call-tools` |
| `tool-failure` | Requests order 0000. The server returns an MCP error. Both tool spans show failure and the agent still answers. | `pnpm --dir tools/checker check mcp/rust-rmcp --scenario tool-failure` |

## Entry points

The [scenario launcher](../../../tools/checker/mcp-client/scenario.ts) starts the [server](src/main.rs) on a free loopback port, reads its `/mcp` URL and runs the shared agent. The server advertises `getOrder` and `trackPackage`. It exits when the launcher closes stdin.

## Driving it

### Check it offline

From a fresh clone, run these commands at the repository root. The third line builds `target/debug/rust-rmcp`, the server binary that the scenarios start.

```sh
pnpm --dir tools/checker install --frozen-lockfile
pnpm --dir tools/checker/mcp-client install --frozen-lockfile
(cd examples/mcp/rust-rmcp && cargo build --locked)
pnpm --dir tools/checker run doctor mcp/rust-rmcp
pnpm --dir tools/checker check mcp/rust-rmcp
```

The last command runs both scenarios. Expect `PASS` for each, including the known gaps below. Inspect `runs/examples/mcp/rust-rmcp/<scenario>/results.json`. The checker compares the app's own record of each action with the trace.

### What to look for in the trace

- `call-tools` has three model calls. Each of the two client tool spans has an `mcp.server` span from the Rust process under it, named `tools/call getOrder` and `tools/call trackPackage`.
- `tool-failure` has two model calls and one tool call. Both the client tool span and the server's `tools/call getOrder` show error status and `error.type = tool_error`, though HTTP succeeded.

<details>
<summary>Paid check with hosted Sentry for maintainers</summary>

This paid run sends real model requests through OpenRouter and traces to the dedicated `mcp-rust-rmcp` project in the team's Sentry organization. Sign in to the Sentry CLI and the team's 1Password account, or supply the three credentials the [live guide](../../../docs/system/checker.md#3-live-mode) describes. You don't need it to use or adapt the example.

```sh
pnpm --dir tools/checker live mcp/rust-rmcp --max-cost 0.03
```

Open the printed trace links and compare the calls with the scenario table. The live check also verifies storage and token totals against the provider.

</details>

## Gaps

- The server continues each incoming trace by hand and marks returned errors (`mcp-request`). The Sentry Rust SDK does not start an MCP transaction for an incoming tool call.
- The shared client records a function ID on the agent but leaves agent names empty (`no-agent-name`). The `agents-named` and `agent-name-on-children` checks are expected failures. Hosted Sentry must find the agent by function ID, and filtering child calls by caller is still incomplete.

[sentry-manual.yaml](sentry-manual.yaml) lists each entry with its reason.

## Gotchas

Build the server before running the checks. The server exits at start-up when `SENTRY_DSN` is unset, because `main()` reads it with `?`. The checker always sets it. Both processes send envelopes to Sentry Local offline. Only the client needs the model key. Order and package identifiers are synthetic and may appear in client spans.

## Last live run

On 15 December 2026, an independent run of the [verified code](https://github.com/getsentry/sentry-agent-tracing-examples/commit/9550048e254e54bea68e0af1f3f319b895c73d6b) passed 2 of 2 live scenarios with the known gaps above. It used sentry 0.49.6, rmcp 3.15.0 and `@sentry/node` 11.26.0. OpenRouter cost $0.000313.

| Scenario | Hosted Sentry | Spans stored | Model calls |
| --- | --- | --- | --- |
| `call-tools` | [trace 1](https://sentry-developer-experience.sentry.io/explore/traces/trace/37ba26c55acb4b97b3d098a5dd6b1fc2/) | 16 | 3 |
| `tool-failure` | [trace 1](https://sentry-developer-experience.sentry.io/explore/traces/trace/66e779ddf4664a8db25e848745126d5a/) | 11 | 2 |

The server received the client trace on all three tool calls. Both ends marked the missing order as a tool error.

## Run it for real

To send traces to your own Sentry project, export `SENTRY_DSN` and `OPENROUTER_API_KEY`. [.env.example](.env.example) lists them with the optional `OPENROUTER_MODEL` and `MODEL_BASE_URL`. These runs make paid model calls. After the install and build above, run one scenario from `examples/mcp/rust-rmcp`.

```sh
cd examples/mcp/rust-rmcp
node ../../../tools/checker/mcp-client/scenario.ts call-tools ./target/debug/rust-rmcp
node ../../../tools/checker/mcp-client/scenario.ts tool-failure ./target/debug/rust-rmcp
```

The launcher passes only `SENTRY_DSN` to the server and keeps the model key in the client. To point the shared client at a server you already run, follow [Connect your own local server](../../../tools/checker/mcp-client/README.md#connect-your-own-local-server).
