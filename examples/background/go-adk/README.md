# Check stock in a Go worker with Google ADK

[All examples](../../../README.md#choose-an-example) · [How tracing works](#how-tracing-works) · [Run it](#driving-it)

## What it is

A worker gets stock codes such as `A12` and `B14` and runs a Google ADK agent for each one. The agent calls a local `check_stock` tool and reports how many units are left. Each code is a separate job with its own trace and conversation, even when one process handles several. The worker records prompts and replies only when `SENTRY_ENVIRONMENT=development`. In production, Sentry still gets the model, token counts and timings.

[Run it locally](#driving-it) with Go 1.27.5, Node 24 and pnpm 12. No accounts or keys required.

### How tracing works

- **Automatic.** Google ADK emits OpenTelemetry spans for the `stock-auditor` agent, its model calls and the `check_stock` tool. ADK's OpenAI-compatible client calls OpenRouter.
- **App code.** The [worker](main.go) starts a `check stock` span for each job. It sets `OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT` to `SPAN_ONLY` in development and to `false` everywhere else, which is how ADK decides whether to record messages. A span processor in [`telemetry.go`](telemetry.go) copies the job's session ID to every child span as the conversation ID. It also turns structured message lists into JSON strings so Sentry can search them.
- **Delivery.** `sentryotlp.NewTraceExporter` from sentry-go sends the spans over OTLP. The worker shuts down the tracer provider before it exits, which sends any pending spans.

To copy this into your worker, take the `sentry.Init`, exporter and tracer provider setup at the end of [`main.go`](main.go), the per-job root span, and the `jobSpans` processor from [`telemetry.go`](telemetry.go). Decide where content capture belongs before you set the environment variable. The stock request in this example includes a customer email.

The `CHECKER_EVIDENCE_FILE` block and the check on `calls` in [`main.go`](main.go) exist only for the checks. So does [`emulate.yaml`](emulate.yaml).

## Scenarios

| Scenario | What it plays | Run one offline from the repo root |
| --- | --- | --- |
| `run` | Codes A12 and B14 in one process, in development. Two separate jobs report eight units and one unit. | `pnpm --dir tools/checker check background/go-adk --scenario run` |
| `tool-failure` | Code X99, which is not in stock. The `check_stock` span fails and the job reports the missing item. | `pnpm --dir tools/checker check background/go-adk --scenario tool-failure` |
| `production` | Code A12 with `SENTRY_ENVIRONMENT=production`. Message capture is off. | `pnpm --dir tools/checker check background/go-adk --scenario production` |

## Entry points

The [CLI](main.go) takes one or more stock codes and processes them in order. Each code runs the ADK runner with its own session. The sample inventory has A12 and B14. Use X99 for a missing item.

## Driving it

From a fresh clone, run these from the repo root. You need Go 1.27.5, Node 24 and pnpm 12. The offline check uses scripted model replies and a local OTLP receiver, so it needs no keys.

```sh
pnpm --dir tools/checker install --frozen-lockfile
(cd examples/background/go-adk && go mod download && go build .)
pnpm --dir tools/checker run doctor background/go-adk
pnpm --dir tools/checker check background/go-adk
```

Expect 3 passing scenarios. Each scenario writes `runs/examples/background/go-adk/<scenario>/results.json`. The checker compares the app's own record of each tool call with the trace.

What each trace holds:

- `run` has two traces, one per code, each under its own `check stock` span. The two jobs have different conversation IDs.
- `tool-failure` has a failed `check_stock` span under the agent and an explanation of the missing item.
- `production` keeps the model and token counts. The raw capture has no message text and no copy of the synthetic email `night-shift@example.com`.

## Setup notes

- Only `SENTRY_ENVIRONMENT=development` turns on span content. Any other value, or none, records no messages.
- Build the binary before the check. The scenarios run `./go-adk` from the example folder.

## Run it for real

Set `SENTRY_DSN` and `OPENROUTER_API_KEY` in your shell. These commands use paid model calls and send traces to your Sentry project. Start in the repository root.

```sh
cd examples/background/go-adk
go build .
SENTRY_ENVIRONMENT=development ./go-adk A12 B14
```

The worker prints one reply per code. [`.env.example`](.env.example) lists the same variables. `MODEL_BASE_URL` defaults to OpenRouter.
