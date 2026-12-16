# Order support with Anthropic and Go

## What it is

An HTTP chat assistant checks a customer’s order in SQLite. Follow a question from the chat request through a tool call to the database and back.

### How tracing works

- **Automatic** — The [Anthropic Go SDK](go.mod) creates the agent, model and tool spans when the [chat handler](main.go) runs Anthropic’s tool runner. Live requests go through OpenRouter.
- **App code** — The handler passes the chat ID, traces the HTTP request and SQLite lookup, and reports provider failures without the response body. Only scripted scenarios enable message capture.
- **Delivery** — Sentry’s Go exporter sends the OpenTelemetry spans over OTLP. The Go SDK also sends the error and log from a failed request.

## Scenarios

After setup, run any one of these from the repository root.

| Scenario | What to look for | Offline command |
| --- | --- | --- |
| `two-turns` | Ask about 1042 twice, then 1093 in another chat. Expect three traces, two conversation IDs and a query under each order lookup. | `pnpm --dir tools/checker check chat/go-anthropic --scenario two-turns` |
| `tool-failure` | Ask for missing order 9999. The failed tool stays in the same trace as the final answer. | `pnpm --dir tools/checker check chat/go-anthropic --scenario tool-failure` |
| `provider-error` | Simulate a provider error. Expect HTTP 502 with a linked error and log. Offline only. | `pnpm --dir tools/checker check chat/go-anthropic --scenario provider-error` |

## Entry points

The [scenario driver](scenario.go) posts the question, chat ID and prior turns to the real [POST /chat handler](main.go) on a temporary loopback server. Running `./go-anthropic` without arguments serves the route on port 8080 with message capture off.

## Driving it

Use Go 1.27.5, Node 24 and pnpm 12. The offline check needs no credentials.

```sh
pnpm --dir tools/checker install --frozen-lockfile
(cd examples/chat/go-anthropic && go mod download && go build .)
pnpm --dir tools/checker run doctor chat/go-anthropic
pnpm --dir tools/checker check chat/go-anthropic
```

Expect 3 passing scenarios including the known gaps below. Inspect `runs/examples/chat/go-anthropic/<scenario>/results.json`. The checker compares the application's own record of each action with the trace.

For a paid run, sign in to the Sentry CLI and the team's 1Password account, or supply the three credentials described in the [live guide](../../../docs/system/checker.md#3-live-mode). Use the dedicated `chat-go-anthropic` project.

```sh
pnpm --dir tools/checker live chat/go-anthropic --max-cost 0.03
```

Open the printed trace links and compare the calls with the scenario table. The live check also verifies storage and token totals against the provider.

## Gaps

The runner has no agent name on its span or its children (`runner-name`). Hosted search also lacks the caller. The live Conversations API still returns the correct prompts and replies. The SDK emits the deprecated `gen_ai.tool.type` field. See the [instrumentation ledger](sentry-manual.yaml).

## Gotchas

The scripted orders are synthetic. Only the scenarios opt in to recording message text. The Anthropic client adds `/v1/messages` to the OpenRouter base URL, so use `/api` without another `/v1`. The in-memory database resets on exit.

## Last live run

15 December 2026, [verified code](https://github.com/getsentry/sentry-agent-tracing-examples/commit/9550048e254e54bea68e0af1f3f319b895c73d6b). sentry-go v0.50.1 and anthropic-sdk-go v2.18.0. An independent run passed 2 of 2 live scenarios with the known gaps above. OpenRouter cost $0.000660.

| Scenario | Hosted Sentry | Spans stored | Model calls |
| --- | --- | --- | --- |
| `two-turns` | [trace 1](https://sentry-developer-experience.sentry.io/explore/traces/trace/67608603588a9abb3c75a8738ebaf069/), [trace 2](https://sentry-developer-experience.sentry.io/explore/traces/trace/5c244dc4824a46e22d1517ba981fd1de/), [trace 3](https://sentry-developer-experience.sentry.io/explore/traces/trace/d8dda97d2851bd6af703735fa639ae3b/) | 18 | 6 |
| `tool-failure` | [trace 1](https://sentry-developer-experience.sentry.io/explore/traces/trace/c348faff5629e2787116d7d3908385d3/) | 6 | 2 |

The Conversations API returned all four prompts and final replies in order. The provider outage is offline only.
