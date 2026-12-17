# Track a shipment with OpenAI Agents and FastMCP

[All examples](../../../README.md#choose-an-example) · [How tracing works](#how-tracing-works) · [Known gaps](#gaps)

## What it is

A customer types "Where is my package?" into a command-line app. A Python OpenAI Agents client calls `getOrder` and then `trackPackage` on a local FastMCP order service over Streamable HTTP, then answers that the package is at the Toronto sorting centre. In Sentry, one trace holds the agent run, each client tool call and the matching `mcp.server` span from the order service. The customer's private lookup key reaches the server but never the model or Sentry.

[Run it locally](#driving-it) with [uv](https://docs.astral.sh/uv/), Python 3.13 or later, Node 24 or later and [pnpm](https://pnpm.io/). No accounts, keys or Docker required.

### How tracing works

Both processes call `configure()` from the same [Sentry setup](instrument.py) before they build the agent or the server. `sentry-sdk` 3.1.0 then records these without extra code:

- The agent run, each model call and each tool call in the [OpenAI Agents client](client.py).
- One `mcp.server` span for each tool call that reaches the [FastMCP server](scenario.py), under the client tool span that made it.
- Prompts and replies. The 3.x SDK records them by default.

This app adds the lines below. Each one carries a `sentry-manual:` comment naming its entry in [sentry-manual.yaml](sentry-manual.yaml).

- [client.py](client.py) wraps the run in a `cli` span (`cli-trace`), sets a fresh conversation ID (`conversation-id`) and flushes before it exits (`flush-on-exit`). [scenario.py](scenario.py) flushes the server the same way.
- [instrument.py](instrument.py) sends trace headers only to the MCP server URL, not to the model API (`cli-trace`).
- [instrument.py](instrument.py) turns off MCP inputs, HTTP bodies and local variables in stack traces (`private-lookup`). The key travels in the HTTP request and sits in a local variable, so all three are needed.
- `mark_tool_error()` in [instrument.py](instrument.py) marks the active tool span as failed. The client and the server each call it when a tool returns an error over HTTP 200 (`mcp-tool-error`).

Use [the tracing setup](instrument.py), the [server tools](scenario.py) and the marked lines in [the client](client.py). Keep your own sampling policy. The demo sets `traces_sample_rate=1.0` to capture every request.

The client adds the lookup key only inside the tool call, so it never enters the conversation. Some code exists only for the checks, and you can leave it out:

- The `CHECKER_EVIDENCE_FILE` block and the result checks that raise in `client.py`.
- The `run()` function in [scenario.py](scenario.py), which starts the server on a free loopback port and runs the client against it. Your own server start-up takes its place.

## Scenarios

Run each command from the repository root after the [setup in Driving it](#driving-it). Each plays one turn with a scripted model, a real client and server, and [Sentry Local](https://cli.sentry.dev/commands/local/).

| Scenario | What it plays | Command |
| --- | --- | --- |
| `call-tools` | Looks up a shipped order, then tracks it to the Toronto sorting centre. | `pnpm --dir tools/checker check mcp/python-fastmcp --scenario call-tools` |
| `tool-failure` | Uses an unknown key. The server returns `isError: true` and the agent says it couldn't find the order. | `pnpm --dir tools/checker check mcp/python-fastmcp --scenario tool-failure` |

## Entry points

[The CLI](client.py) calls `getOrder` and, for a shipped order, `trackPackage` on `POST /mcp`. [The scenario](scenario.py) starts the service on a free loopback port, runs the CLI in a separate process and closes the service.

## Driving it

### Check it offline

From a fresh clone, run these commands at the repository root.

```sh
pnpm --dir tools/checker install --frozen-lockfile
uv --directory examples/mcp/python-fastmcp sync --frozen
pnpm --dir tools/checker check mcp/python-fastmcp
```

The last command runs both scenarios. Expect `PASS` for each, including the known gaps below. `runs/examples/mcp/python-fastmcp/summary.json` holds the overall result. Each scenario folder under `runs/examples/mcp/python-fastmcp/` holds `results.json` and `capture.ndjson`, which is everything the SDK sent. If a result surprises you, run `pnpm --dir tools/checker run doctor mcp/python-fastmcp` first.

### What to look for in the trace

Each `cli` trace starts one agent run.

- `call-tools` has three model calls. Expand both `execute_tool` spans to see the matching `mcp.server` spans and their results, "Shipped" and "Toronto sorting centre".
- `tool-failure` has two model calls and one tool call. Both sides of `getOrder` show error status and `error.type = tool_error` even though HTTP succeeded.
- Neither synthetic lookup key, `demo-known-7R4` or `demo-missing-4P2`, appears anywhere. The checker searches the whole capture for both.

<details>
<summary>Paid check with hosted Sentry for maintainers</summary>

This paid run sends real model requests through OpenRouter and traces to the `mcp-python-fastmcp` project in the team's Sentry organization. The order service stays local. The [live command](../../../docs/system/checker.md#3-live-mode) fetches its own credentials from the team's 1Password account and the signed-in Sentry CLI. You don't need it to use or adapt the example.

```sh
pnpm --dir tools/checker live mcp/python-fastmcp --max-cost 0.03
```

Look for a `PASS` summary covering both scenarios. Open the printed trace links, or find the traces in Sentry under **Explore** and then **Traces**.

</details>

## Gaps

- The transcript check expects `gen_ai.input.messages`. [The Python SDK uses the earlier field](https://github.com/getsentry/sentry-python/issues/8426), so `transcript-has-user-message` is an expected failure (`no-input-messages`). The SDK also sends the older `gen_ai.response.*` and `mcp.request.id` fields.
- A [returned MCP failure](../../../docs/system/drafts/python-mcp-tool-error.md) leaves the server span marked successful. [The helper](instrument.py) marks the active tool span as failed on each side when the result signals an error (`mcp-tool-error`).

[sentry-manual.yaml](sentry-manual.yaml) lists every check and workaround with its reason.

## Gotchas

Initialize Sentry **before** constructing the FastMCP server, or the tool spans are missing. The Python SDK never sends trace headers to the Sentry DSN's host, whatever the port. The checker uses `127.0.0.1` for Sentry, so the client reaches the same machine through `localhost`. A live run can take several minutes while Sentry indexes the trace.

## Last live run

An independent run on 2026-12-15 UTC at [`bb5e91d`](https://github.com/getsentry/sentry-agent-tracing-examples/commit/bb5e91dc7bd845c3c888c58e2c86f69aea770c1d) with `sentry-sdk` 3.1.0 returned **PASS+NOTES**, which means it passed with the known gaps noted. Sentry stored all 52 captured spans. OpenRouter charged $0.000360.

- [call-tools](https://sentry-developer-experience.sentry.io/explore/traces/trace/4b9669e5801547b1ab63c43813b939ad/) (32 spans)
- [tool-failure](https://sentry-developer-experience.sentry.io/explore/traces/trace/205a249e3b524b1caa33a0e93d7f077f/) (20 spans)

## Run it for real

To send traces to your own Sentry project, export `SENTRY_DSN` and `OPENROUTER_API_KEY`. [.env.example](.env.example) lists them with the optional `OPENROUTER_MODEL` and `MODEL_BASE_URL`. These runs make paid model calls. After the install above, run one scenario from `examples/mcp/python-fastmcp`.

```sh
cd examples/mcp/python-fastmcp
uv run --no-sync python scenario.py call-tools
uv run --no-sync python scenario.py tool-failure
```

Each run starts the order service, prints the agent's answer and exits.
