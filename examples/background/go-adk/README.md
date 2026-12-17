# Check stock in a Go worker with Google ADK

[All examples](../../../README.md#choose-an-example) · [How tracing works](#how-tracing-works) · [Known gaps](#gaps)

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

Expect 3 passing scenarios, including the known gaps below. Each scenario writes `runs/examples/background/go-adk/<scenario>/results.json`. The checker compares the app's own record of each tool call with the trace.

What each trace holds:

- `run` has two traces, one per code, each under its own `check stock` span. The two jobs have different conversation IDs.
- `tool-failure` has a failed `check_stock` span under the agent and an explanation of the missing item.
- `production` keeps the model and token counts. The raw capture has no message text and no copy of the synthetic email `night-shift@example.com`.

<details>
<summary>Live check, for maintainers</summary>

The live check calls OpenRouter and sends to the `background-go-adk` project. It reads the OpenRouter key from the team's 1Password and the Sentry credentials from a logged-in `sentry` CLI. You can export the three credentials yourself instead, as described in [live mode](../../../docs/system/checker.md#3-live-mode).

```sh
pnpm --dir tools/checker live background/go-adk --max-cost 0.03
```

Open the printed trace links and compare them with the list above. The live check also compares storage and token totals with what the provider reported.

</details>

## Gaps

These are recorded in the [manual instrumentation ledger](sentry-manual.yaml).

- ADK leaves the caller off child spans (`child-context`, visible). Hosted Sentry attributed every child to the agent, so the live check relies on that.
- ADK sets the session ID on the agent span only (`job-context`). The processor in [`telemetry.go`](telemetry.go) copies it to the model and tool spans.
- Hosted Sentry could not search nested message lists (`messages`). The same processor turns them into JSON strings.
- The per-job root span and development-only content are app choices (`job-root`, `development-only`).

## Gotchas

- Only `SENTRY_ENVIRONMENT=development` turns on span content. Any other value, or none, records no messages.
- Build the binary before the check. The scenarios run `./go-adk` from the example folder.

## Last live run

15 December 2026, [verified code](https://github.com/getsentry/sentry-agent-tracing-examples/commit/9550048e254e54bea68e0af1f3f319b895c73d6b). sentry-go v0.50.1 and ADK v2.9.0. An independent run passed 3 of 3 live scenarios with the known gaps above. OpenRouter cost $0.000691. The two jobs had distinct session IDs. The production job kept token counts and excluded the seeded email.

<details>
<summary>Traces from that run</summary>

| Scenario | Hosted Sentry | Spans stored | Model calls |
| --- | --- | --- | --- |
| `run` | [trace 1](https://sentry-developer-experience.sentry.io/explore/traces/trace/8ec61c2a17771eedbb492c7c5d71fcb6/), [trace 2](https://sentry-developer-experience.sentry.io/explore/traces/trace/45e676e9a47e2210cfe7879a63959586/) | 12 | 4 |
| `tool-failure` | [trace 1](https://sentry-developer-experience.sentry.io/explore/traces/trace/572bcbe4edf6676e98f4a9227c5e520f/) | 6 | 2 |
| `production` | [trace 1](https://sentry-developer-experience.sentry.io/explore/traces/trace/ff80aa01bd0e3c1025665fc98b4227a7/) | 6 | 2 |

</details>

## Run it for real

Set `SENTRY_DSN` and `OPENROUTER_API_KEY` in your shell. These commands use paid model calls and send traces to your Sentry project. Start in the repository root.

```sh
cd examples/background/go-adk
go build .
SENTRY_ENVIRONMENT=development ./go-adk A12 B14
```

The worker prints one reply per code. [`.env.example`](.env.example) lists the same variables. `MODEL_BASE_URL` defaults to OpenRouter.
