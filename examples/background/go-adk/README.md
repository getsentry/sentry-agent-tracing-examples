# Stock checks with Google ADK and Go

## What it is

A worker checks a stock code with a local inventory tool. Each job gets its own session and trace. The worker records conversation text only in development.

### How tracing works

- **Automatic** — Google ADK emits OpenTelemetry spans for the stock agent, model calls and inventory tool. ADK’s OpenAI-compatible client calls OpenRouter.
- **App code** — The [worker](main.go) starts a trace per job and limits message capture to development. A [span processor](telemetry.go) copies the session ID to child spans and converts structured messages to JSON strings for Sentry search.
- **Delivery** — Sentry’s Go exporter sends the spans over OTLP. The worker shuts down the tracer provider to flush pending spans.

## Scenarios

After setup, run any one of these from the repository root.

| Scenario | What to look for | Offline command |
| --- | --- | --- |
| `run` | Process A12 and B14 in one process. Expect two separate jobs with stock counts of eight and one. | `pnpm --dir tools/checker check background/go-adk --scenario run` |
| `tool-failure` | Request X99. Expect a failed check_stock span and an explanation. | `pnpm --dir tools/checker check background/go-adk --scenario tool-failure` |
| `production` | Repeat A12 with message capture off. Expect model and token data with no synthetic email in the raw capture. | `pnpm --dir tools/checker check background/go-adk --scenario production` |

## Entry points

The [CLI](main.go) takes one or more stock codes. Each invokes the ADK runner with its own session. The worker sends OpenTelemetry spans via the Sentry Go OTLP exporter.

## Driving it

Use Go 1.27.5, Node 24 and pnpm 12. The offline check needs no credentials.

```sh
pnpm --dir tools/checker install --frozen-lockfile
(cd examples/background/go-adk && go mod download && go build .)
pnpm --dir tools/checker run doctor background/go-adk
pnpm --dir tools/checker check background/go-adk
```

Expect 3 passing scenarios including the known gaps below. Inspect `runs/examples/background/go-adk/<scenario>/results.json`. The checker compares the application's own record of each action with the trace.

For a paid run, sign in to the Sentry CLI and the team's 1Password account, or supply the three credentials described in the [live guide](../../../docs/system/checker.md#3-live-mode). Use the dedicated `background-go-adk` project.

```sh
pnpm --dir tools/checker live background/go-adk --max-cost 0.03
```

Open the printed trace links and compare the calls with the scenario table. The live check also verifies storage and token totals against the provider.

## Gaps

ADK omits the caller on child spans (`child-context`). The live check requires hosted attribution. The [export processor](telemetry.go) copies the job ID to children and serializes structured message lists so hosted search can read them. See the [instrumentation ledger](sentry-manual.yaml).

## Gotchas

Only `SENTRY_ENVIRONMENT=development` enables span content. The CLI processes the supplied codes in order. Use A12 and B14 for the sample inventory and X99 for the missing item.

## Last live run

15 December 2026, [verified code](https://github.com/getsentry/sentry-agent-tracing-examples/commit/9550048e254e54bea68e0af1f3f319b895c73d6b). sentry-go v0.50.1 and ADK v2.9.0. An independent run passed 3 of 3 live scenarios with the known gaps above. OpenRouter cost $0.000691.

| Scenario | Hosted Sentry | Spans stored | Model calls |
| --- | --- | --- | --- |
| `run` | [trace 1](https://sentry-developer-experience.sentry.io/explore/traces/trace/8ec61c2a17771eedbb492c7c5d71fcb6/), [trace 2](https://sentry-developer-experience.sentry.io/explore/traces/trace/45e676e9a47e2210cfe7879a63959586/) | 12 | 4 |
| `tool-failure` | [trace 1](https://sentry-developer-experience.sentry.io/explore/traces/trace/572bcbe4edf6676e98f4a9227c5e520f/) | 6 | 2 |
| `production` | [trace 1](https://sentry-developer-experience.sentry.io/explore/traces/trace/ff80aa01bd0e3c1025665fc98b4227a7/) | 6 | 2 |

The two jobs had distinct session IDs. The production job kept token counts and excluded the seeded email.
