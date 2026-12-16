# Warehouse dispatch with Rig and Rust

## What it is

A dispatch worker asks a local tool which warehouse bay holds each item. The scenarios check that masking removes contact and payment details and that failed lookups appear in the trace.

### How tracing works

- **Automatic** — Rig emits model and tool spans through Rust’s `tracing` library. It calls OpenRouter through an OpenAI-compatible client.
- **App code** — The [worker](src/main.rs) creates the job and agent spans and drops all `tracing` events because they can repeat the raw request. Its [HTTP wrapper](src/transport.rs) marks failed model calls. The [Collector](collector.yaml) uses the job’s trace ID as the conversation ID on AI spans, converts token counts to numbers and marks failed tools.
- **Delivery** — The local OpenTelemetry Collector masks sensitive values and forwards spans over OTLP. Only the [scrub probe](scenario.mjs) bypasses local masking to check Sentry’s rules with synthetic data.

## Scenarios

After setup, run any one of these from the repository root.

| Scenario | What to look for | Offline command |
| --- | --- | --- |
| `run` | Locate A12 and B14. Expect two separate job traces and no seeded values in either export. | `pnpm --dir tools/checker check background/rust-rig --scenario run` |
| `tool-failure` | Look up X99. The failed locate call stays under the dispatch agent. | `pnpm --dir tools/checker check background/rust-rig --scenario tool-failure` |
| `provider-error` | Return HTTP 500 before any tool runs. Expect a failed model call and the full job trace before exit. Offline only. | `pnpm --dir tools/checker check background/rust-rig --scenario provider-error` |
| `scrub-probe` | Send synthetic values through the isolated probe. The live check verifies masking on Sentry’s servers. | `pnpm --dir tools/checker check background/rust-rig --scenario scrub-probe` |

## Entry points

The [launcher](scenario.mjs) starts the Collector and runs the [Rust CLI](src/main.rs) once with the requested codes. On a provider HTTP failure, the CLI prints the status and exits with code 2 after flushing the trace. The [Collector configuration](collector.yaml) groups spans by job, converts token counts to integers and marks tool failures.

## Driving it

Use stable Rust with Cargo (tested with 1.100), Node 24 and pnpm 12. The offline check needs no credentials.

```sh
pnpm --dir tools/checker install --frozen-lockfile
export PATH="$PWD/runs/collector:$PATH"
command -v otelcol-contrib || bash examples/background/rust-rig/install-collector.sh "$PWD/runs/collector"
(cd examples/background/rust-rig && cargo build --locked)
pnpm --dir tools/checker run doctor background/rust-rig
pnpm --dir tools/checker check background/rust-rig
```

Expect 4 passing scenarios including the known gaps below. Inspect `runs/examples/background/rust-rig/<scenario>/results.json`. The checker compares the application's own record of each action with the trace.

For a paid run, sign in to the Sentry CLI and the team's 1Password account, or supply the three credentials described in the [live guide](../../../docs/system/checker.md#3-live-mode). Use the dedicated `background-rust-rig` project.

```sh
pnpm --dir tools/checker live background/rust-rig --max-cost 0.03
```

Open the printed trace links and compare the calls with the scenario table. The live check also verifies storage and token totals against the provider.

## Gaps

Rig omits the caller on the tool span (`tool-name`). Hosted Sentry must supply it. The Collector translates token and error fields (`token-counts` and `tool-status`). The [HTTP transport](src/transport.rs) marks failed model calls on the active span (`provider-status`). Rig still emits the deprecated `gen_ai.tool.type` field. See the [instrumentation ledger](sentry-manual.yaml).

## Gotchas

Use otelcol-contrib 0.167.0. The installer verifies the download for Linux x86-64 or macOS arm64. Other platforms need the [contrib distribution](https://github.com/open-telemetry/opentelemetry-collector-releases/releases/tag/v0.167.0) on PATH.

Keep real data out of this example. The probe bypasses local masking on purpose and requires a project with email, phone and card scrubbing. Normal jobs mask all three. The exporter excludes debug events because they can repeat the raw request outside the masked attributes. The Collector sees unmasked spans locally. Its patterns cover these sample formats only.

Provider errors show up as failed spans. The worker reports an HTTP status or error category so the provider response body stays out of logs. It creates no separate Sentry issue. If the job and trace export both fail, the CLI reports the job failure. Use the checker’s delivery result to confirm the trace arrived.

## Last live run

15 December 2026, [verified code](https://github.com/getsentry/sentry-agent-tracing-examples/commit/b57bb4959adec42c60a3c2f9ac613e1df11e83a2). sentry 0.49.6, rig-core and rig-agent 0.47.2, otelcol-contrib 0.167.0. An independent run passed 3 of 3 live scenarios with the known gaps above. OpenRouter cost $0.000562.

| Scenario | Hosted Sentry | Spans stored | Model calls |
| --- | --- | --- | --- |
| `run` | [trace 1](https://sentry-developer-experience.sentry.io/explore/traces/trace/fd337bc289249c4482ce826d8410ffb8/), [trace 2](https://sentry-developer-experience.sentry.io/explore/traces/trace/71924aa5eb23bfb9cd68e3590d00747e/) | 10 | 4 |
| `tool-failure` | [trace 1](https://sentry-developer-experience.sentry.io/explore/traces/trace/0136522c416d050294b269554181f4ed/) | 5 | 2 |
| `scrub-probe` | [trace 1](https://sentry-developer-experience.sentry.io/explore/traces/trace/b59bccbfc3e28834607a88f383dc1708/) | 5 | 2 |

The raw export excluded the three seeded values on normal jobs. Hosted Sentry masked them in the separate probe. The model outage is offline only.
