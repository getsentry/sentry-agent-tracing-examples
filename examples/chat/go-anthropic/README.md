# Order support chat with Anthropic and Go

A customer asks "Where is order 1042?", and a Go HTTP handler runs Anthropic's tool runner, which checks the order in SQLite and answers. Sentry shows the request, the agent, both model calls, the tool call and its query in one trace.

To try it, go to [Run it locally](#run-it-locally). You need Go 1.27.5, Node.js 24 and pnpm 12. You need no API keys.

## What it is

An HTTP chat assistant written in Go. You can follow one question from the chat request, through the `order_status` tool call, to the SQLite query and back. A follow-up in the same chat lands in the same conversation in Sentry.

The lesson is how Go reaches Sentry's agent views. The Anthropic Go SDK emits OpenTelemetry spans, and Sentry's Go OTLP exporter sends them to Sentry.

### How tracing works

- **Automatic.** The [Anthropic Go SDK](go.mod) creates the agent, model and tool spans when the [chat handler](main.go) runs Anthropic's tool runner. Live requests go through OpenRouter.
- **App code.** The handler passes the chat ID, traces the HTTP request and the SQLite lookup, and reports provider failures without the response body. Only the scripted scenarios turn on message capture.
- **Delivery.** Sentry's Go exporter sends the OpenTelemetry spans over OTLP. The Go SDK also sends the error and the log from a failed request.

### Add it to your own app

Everything is in [main.go](main.go). Copy these parts into your own service:

1. In `main`, call `sentry.Init`, create the exporter with `sentryotlp.NewTraceExporter(ctx, dsn)`, and set it on an OpenTelemetry tracer provider.
2. Pass `option.WithOpenTelemetryConversationID(chatID)` to `NewToolRunner`, so follow-up questions group into one conversation.
3. Choose the content mode on the Anthropic client with `option.WithOpenTelemetryTracesContentMode`. anthropic-sdk-go v2.18.0 records metadata only by default. This app switches to full content only for the scripted scenarios, so the checker can read the transcript.
4. Optionally, start your own server span around the route and a span around each query, as the `http-root` and `query` items do. Anthropic's spans then sit under your request.
5. Optionally, report a failed model call as this handler does. It sets the error status, captures a sanitized exception and log with the chat ID, and returns HTTP 502 without the provider's response body.

[scenario.go](scenario.go), [emulate.yaml](emulate.yaml) and [example.yaml](example.yaml) exist only for the checks, so you can skip them. Each Sentry line beyond the basic setup carries a `sentry-manual: <id>` comment, and [sentry-manual.yaml](sentry-manual.yaml) says why it is there.

## Scenarios

After [setup](#run-it-locally), run any one of these from the repository root.

| Scenario | What it plays and what to look for | Command |
| --- | --- | --- |
| `two-turns` | Asks about 1042 twice, then about 1093 in another chat. Expect three traces, two conversation IDs and a query under each order lookup. | `pnpm --dir tools/checker check chat/go-anthropic --scenario two-turns` |
| `tool-failure` | Asks for missing order 9999. The failed tool stays in the same trace as the final answer. | `pnpm --dir tools/checker check chat/go-anthropic --scenario tool-failure` |
| `provider-error` | Simulates a provider error. Expect HTTP 502 with a linked error and log. Offline only. | `pnpm --dir tools/checker check chat/go-anthropic --scenario provider-error` |

## Entry points

The [scenario driver](scenario.go) posts the question, the chat ID and the prior turns to the real [POST /chat handler](main.go) on a temporary loopback server. Running `./go-anthropic` without arguments serves the route on port 8080 with message capture off.

## Driving it

### Run it locally

From a fresh clone, run these from the repository root. You need Go 1.27.5, Node.js 24 and pnpm 12. The offline check needs no credentials and costs nothing.

```sh
pnpm --dir tools/checker install --frozen-lockfile
(cd examples/chat/go-anthropic && go mod download && go build .)
pnpm --dir tools/checker run doctor chat/go-anthropic
pnpm --dir tools/checker check chat/go-anthropic
```

Expect 3 passing scenarios, with the known gaps below as expected failures. The results are in `runs/examples/chat/go-anthropic/<scenario>/results.json`. The checker compares the application's own record of each action with the trace.

### What the trace shows

- `two-turns` gives three traces. Each holds `POST /chat`, the agent span, two model calls, the `order_status` tool call and the `SELECT orders` query under it. The first two traces share one conversation ID.
- `tool-failure` gives a failed tool span in the same trace as the final answer.
- `provider-error` gives a `POST /chat` span with error status, an error and a log on the same trace, and an HTTP 502 response.

### Live run (maintainers only)

A paid run sends the scenarios to OpenRouter and the dedicated `chat-go-anthropic` project. Sign in to the Sentry CLI and the team's 1Password account, or supply the three credentials described in the [live guide](../../../docs/system/checker.md#3-live-mode).

```sh
pnpm --dir tools/checker live chat/go-anthropic --max-cost 0.03
```

Open the printed trace links and compare the calls with the scenario table. The live check also verifies storage and token totals against the provider.

## Gaps

- **The runner has no agent name** on its span or its children (`runner-name`, visible). Hosted search also lacks the caller. The live Conversations API still returns the correct prompts and replies. [Draft issue](../../../docs/system/drafts/anthropic-go-runner-name.md).
- The SDK emits the deprecated `gen_ai.tool.type` field.

## Gotchas

- The scripted orders are synthetic. Only the scenarios opt in to recording message text.
- The Anthropic client adds `/v1/messages` to the OpenRouter base URL, so set `MODEL_BASE_URL` to `https://openrouter.ai/api` without another `/v1`.
- The in-memory database resets on exit.

## Last live run

15 December 2026, [verified code](https://github.com/getsentry/sentry-agent-tracing-examples/commit/9550048e254e54bea68e0af1f3f319b895c73d6b), with sentry-go v0.50.1 and anthropic-sdk-go v2.18.0. An independent run passed 2 of 2 live scenarios with the known gaps above. OpenRouter cost $0.000660.

| Scenario | Hosted Sentry | Spans stored | Model calls |
| --- | --- | --- | --- |
| `two-turns` | [trace 1](https://sentry-developer-experience.sentry.io/explore/traces/trace/67608603588a9abb3c75a8738ebaf069/), [trace 2](https://sentry-developer-experience.sentry.io/explore/traces/trace/5c244dc4824a46e22d1517ba981fd1de/), [trace 3](https://sentry-developer-experience.sentry.io/explore/traces/trace/d8dda97d2851bd6af703735fa639ae3b/) | 18 | 6 |
| `tool-failure` | [trace 1](https://sentry-developer-experience.sentry.io/explore/traces/trace/c348faff5629e2787116d7d3908385d3/) | 6 | 2 |

The Conversations API returned all four prompts and final replies in order. The provider outage is offline only.

## Run it for real

Set `SENTRY_DSN` and `OPENROUTER_API_KEY` in your shell. [.env.example](.env.example) lists them with `MODEL_BASE_URL`. Then build and start the server from this folder:

```sh
go build . && ./go-anthropic
```

It listens on `http://127.0.0.1:8080/chat` and records metadata only, without message text. Ask a question with `curl -X POST 127.0.0.1:8080/chat -d '{"ChatID": "demo", "Prompt": "Where is order 1042?"}'`. The database holds orders 1042 and 1093.
