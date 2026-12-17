# Track a shipment with the AI SDK and an MCP server

[All examples](../../../README.md#choose-an-example) · [How tracing works](#how-tracing-works) · [Known gaps](#gaps)

## What it is

A customer types "Where is my package?" into a command-line app. A Vercel AI SDK agent calls `getOrder` and then `trackPackage` on a local MCP order service over Streamable HTTP, then answers that the package is at the Toronto sorting centre. In Sentry, one trace holds the agent run, each client tool call and the matching `mcp.server` span from the order service. The customer's private lookup key reaches the server but never the model or Sentry.

[Run it locally](#driving-it) with Node 24 or later and [pnpm](https://pnpm.io/). No accounts, keys or Docker required.

### How tracing works

Both processes load the same [Sentry setup](instrument.mjs) with `node --import` before any other import. `@sentry/node` 11.27.0 then records these without extra code:

- The agent run, each model call and each client tool call, through its Vercel AI integration.
- One `mcp.server` span for each tool call that reaches the [order service](scenario.ts), through its MCP integration. A result with `isError: true` marks that span as failed.
- Prompts, replies, tool inputs and tool results. Both integrations record content by default.

This app adds the lines below. Each one carries a `sentry-manual:` comment naming its entry in [sentry-manual.yaml](sentry-manual.yaml).

- [client.ts](client.ts) wraps the run in a `cli` span (`cli-trace`), sets a fresh conversation ID (`conversation-id`), passes the agent ID as `telemetry.functionId` (`function-id`) and waits for Sentry to send before it exits (`flush-on-exit`).
- [instrument.mjs](instrument.mjs) sends trace headers only to the MCP server URL, not to the model API (`cli-trace`).
- [instrument.mjs](instrument.mjs) turns off tool inputs on client tool spans, MCP inputs and HTTP bodies (`private-lookup`). Turning off MCP inputs alone still left the key in `http.request.body.data`.
- An `onSpanEnd` hook in [instrument.mjs](instrument.mjs) marks a client tool span as failed when the MCP result has `isError: true` (`mcp-tool-error`).

Use [the tracing setup](instrument.mjs) and the marked lines in [the client](client.ts). Keep your own sampling policy. The demo sets `tracesSampleRate: 1` to capture every request.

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

The last command runs both scenarios. Expect `PASS` for each, including the known gaps below. `runs/examples/mcp/js-mcp-sdk/summary.json` holds the overall result. Each scenario folder under `runs/examples/mcp/js-mcp-sdk/` holds `results.json` and `capture.ndjson`, which is everything the SDK sent. If a result surprises you, run `pnpm --dir tools/checker run doctor mcp/js-mcp-sdk` first.

### What to look for in the trace

Each `cli` trace starts one `invoke_agent order-tracker` run.

- `call-tools` has three model calls. Expand both `execute_tool` spans to see the matching `mcp.server` spans and their results, "Shipped" and "Toronto sorting centre".
- `tool-failure` has two model calls and one tool call. Both sides of `getOrder` show error status and `error.type = tool_error` even though HTTP succeeded.
- Neither synthetic lookup key, `demo-known-7R4` or `demo-missing-4P2`, appears anywhere. The checker searches the whole capture for both.

<details>
<summary>Paid check with hosted Sentry for maintainers</summary>

This paid run sends real model requests through OpenRouter and traces to the `mcp-js-mcp-sdk` project in the team's Sentry organization. The order service stays local. The [live command](../../../docs/system/checker.md#3-live-mode) fetches its own credentials from the team's 1Password account and the signed-in Sentry CLI. You don't need it to use or adapt the example.

```sh
pnpm --dir tools/checker live mcp/js-mcp-sdk --max-cost 0.03
```

Look for a `PASS` summary covering both scenarios. Open the printed trace links, or find the traces in Sentry under **Explore** and then **Traces**. The live check also requires Sentry to identify the `order-tracker` agent.

</details>

## Gaps

- [The client](client.ts) sets `telemetry.functionId` to `order-tracker`. The SDK sends `gen_ai.function_id` only on the agent span and leaves `gen_ai.agent.name` empty (`no-agent-name`). Both agent name checks, `agents-named` and `agent-name-on-children`, are expected failures.
- The SDK also sends the older `mcp.request.id`, `mcp.tool.name` and `mcp.tool.result.*` fields.
- The AI SDK treats an MCP error result as a normal return. The [span hook](instrument.mjs) marks that client tool span as failed (`mcp-tool-error`). The server side does this automatically.

[sentry-manual.yaml](sentry-manual.yaml) lists every check and workaround with its reason.

## Gotchas

Load [the Sentry setup](instrument.mjs) with `node --import` before importing either SDK. MCP SDK v1 uses the initialization handshake, so [the client](client.ts) skips the newer protocol discovery request. A live run can take several minutes while Sentry indexes the trace.

## Last live run

On 2026-12-15 the [explicit function ID change](https://github.com/getsentry/sentry-agent-tracing-examples/commit/62a647e880145af2ec612c37bd315b9431ef982b) passed all 2 live scenarios with `@sentry/node` 11.27.0. Sentry identified the order tracker by function ID in both traces. Model and tool spans still lacked the ID. OpenRouter charged $0.000373.

- [call-tools](https://sentry-developer-experience.sentry.io/explore/traces/trace/43a9e555281847f9ad3d735e52f9fce3/) (28 spans)
- [tool-failure](https://sentry-developer-experience.sentry.io/explore/traces/trace/192829622f584787aa3a0b571fff0980/) (22 spans)

<details>
<summary>Previous independent run</summary>

An independent run on 2026-12-15 UTC at [`2662493`](https://github.com/getsentry/sentry-agent-tracing-examples/commit/266249377761922fadba1b5729b36f1112756f7c) with `@sentry/node` 11.27.0 returned **PASS+NOTES**, which means it passed with the known gaps noted. Sentry stored all 50 captured spans. OpenRouter charged $0.000464.

- [call-tools](https://sentry-developer-experience.sentry.io/explore/traces/trace/d429b0f7bb234e2991d8fb2134ae7b28/) (28 spans)
- [tool-failure](https://sentry-developer-experience.sentry.io/explore/traces/trace/d381619527814b17851b6a2a2554a317/) (22 spans)

</details>

## Run it for real

To send traces to your own Sentry project, export `SENTRY_DSN` and `OPENROUTER_API_KEY`. [.env.example](.env.example) lists them with the optional `OPENROUTER_MODEL` and `MODEL_BASE_URL`. These runs make paid model calls. After the install above, run one scenario from `examples/mcp/js-mcp-sdk`.

```sh
cd examples/mcp/js-mcp-sdk
pnpm scenario call-tools
pnpm scenario tool-failure
```

Each run starts the order service, prints the agent's answer and exits.
