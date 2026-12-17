# Dispatch warehouse jobs with Rig and Rust

## What it is

A dispatch worker gets item codes such as `A12` and `B14` and runs a Rig agent named `dispatch` for each one. The agent calls a local `locate` tool and reports which warehouse bay holds the item. Each request also carries a synthetic email, phone number and card number. Each code is a separate job with its own trace. An OpenTelemetry Collector on your machine masks the contact and payment details before any span leaves it.

The lesson is masking. Rig records the prompt on its spans, so this example sends spans through a local Collector that removes sensitive values first.

To try it, go to [Driving it](#driving-it). The offline check needs stable Rust with Cargo, Node 24, pnpm 12 and `otelcol-contrib` 0.167.0, which the steps install. It needs no keys or accounts.

### How tracing works

- **Automatic.** Rig emits model and tool spans through Rust's `tracing` library. It calls OpenRouter through an OpenAI-compatible client.
- **App code.** The [worker](src/main.rs) creates a `warehouse dispatch` span and a `dispatch` agent span for each job. It drops all `tracing` events because they can repeat the raw request. It records prompt and reply text only when `LOCAL_REDACTION=1`, which the launcher sets. The [HTTP wrapper](src/transport.rs) marks failed model calls. The [Collector configuration](collector.yaml) masks emails, phone numbers and card numbers, uses the trace ID as the conversation ID, turns token counts into numbers and marks failed tools.
- **Delivery.** The Rust OpenTelemetry exporter sends spans to the local Collector, which forwards them to Sentry over OTLP. The worker shuts down the tracer provider before it exits, which sends any pending spans.

To copy this into your worker, take the tracer setup in `main` and the job spans in [`src/main.rs`](src/main.rs), the [HTTP wrapper](src/transport.rs), and [`collector.yaml`](collector.yaml). The Collector's patterns cover the sample formats in this example only. Write patterns for the data your app handles. The Collector sees unmasked spans, so run it where the raw data is allowed to be.

The `CHECKER_EVIDENCE_FILE` block in [`src/main.rs`](src/main.rs) and [`emulate.yaml`](emulate.yaml) exist only for the checks. [`scenario.mjs`](scenario.mjs) starts the Collector and the worker, which you need to run the example by hand too.

## Scenarios

| Scenario | What it plays | Run one offline from the repo root |
| --- | --- | --- |
| `run` | Codes A12 and B14. Two separate job traces, and none of the synthetic values in either export. | `pnpm --dir tools/checker check background/rust-rig --scenario run` |
| `tool-failure` | Code X99, which does not exist. The failed `locate` call stays under the `dispatch` agent. | `pnpm --dir tools/checker check background/rust-rig --scenario tool-failure` |
| `provider-error` | The model API returns HTTP 500 before any tool runs. Offline only. | `pnpm --dir tools/checker check background/rust-rig --scenario provider-error` |
| `scrub-probe` | Sends the synthetic values with local masking turned off, so the live check can test Sentry's own scrubbing. | `pnpm --dir tools/checker check background/rust-rig --scenario scrub-probe` |

## Entry points

The [launcher](scenario.mjs) starts the Collector and runs the [Rust CLI](src/main.rs) once with the codes for the scenario. The CLI processes each code in order. On a model provider HTTP failure, it sends the trace, prints the status and exits with code 2.

## Driving it

From a fresh clone, run these from the repo root. You need stable Rust with Cargo (tested with 1.100), Node 24 and pnpm 12. The third line installs the Collector into `runs/collector` if it is not already on `PATH`. The offline check uses scripted model replies and a local OTLP receiver, so it needs no keys.

```sh
pnpm --dir tools/checker install --frozen-lockfile
export PATH="$PWD/runs/collector:$PATH"
command -v otelcol-contrib || bash examples/background/rust-rig/install-collector.sh "$PWD/runs/collector"
(cd examples/background/rust-rig && cargo build --locked)
pnpm --dir tools/checker run doctor background/rust-rig
pnpm --dir tools/checker check background/rust-rig
```

Expect 4 passing scenarios, including the known gaps below. Each scenario writes `runs/examples/background/rust-rig/<scenario>/results.json`. The checker compares the app's own record of each tool call with the trace.

What each trace holds:

- `run` has two traces, each with `warehouse dispatch`, then the `dispatch` agent, its model calls and one `locate` span. The export has no copy of the email, phone number or card number.
- `tool-failure` has a failed `locate` span with error status and `error.type`, under the agent.
- `provider-error` has a failed model call and the full job trace, sent before the CLI exits. It creates no separate Sentry issue.
- `scrub-probe` has the same shape as one `run` job. The local export still holds the synthetic values on purpose.

<details>
<summary>Live check, for maintainers</summary>

The live check calls OpenRouter and sends to the `background-rust-rig` project. It reads the OpenRouter key from the team's 1Password and the Sentry credentials from a logged-in `sentry` CLI. You can export the three credentials yourself instead, as described in [live mode](../../../docs/system/checker.md#3-live-mode).

```sh
pnpm --dir tools/checker live background/rust-rig --max-cost 0.03
```

Open the printed trace links and compare them with the list above. The live check also compares storage and token totals with what the provider reported. For `scrub-probe`, it checks that Sentry masked the values on its servers. That needs a project with email, phone and card scrubbing turned on.

</details>

## Gaps

These are recorded in the [manual instrumentation ledger](sentry-manual.yaml).

- Rig leaves the calling agent off the tool span (`tool-name`, visible). Hosted Sentry attributes the call to `dispatch` from its parent.
- The `tracing-opentelemetry` bridge exports token counts as strings (`token-counts`). The Collector turns them into integers.
- Rig reports `gen_ai.tool.error.type` but no error status on a failed tool (`tool-status`). The Collector sets both.
- Rig leaves the model span successful on HTTP 500 (`provider-status`). The [HTTP wrapper](src/transport.rs) marks it failed.
- Rig still emits the deprecated `gen_ai.tool.type` field.
- Masking, the per-job spans and the conversation ID are app choices (`redaction`, `job-root`, `job-context`).

## Gotchas

- Use `otelcol-contrib` 0.167.0. The installer verifies the download for Linux x86-64 and macOS arm64. On other platforms, put the [contrib distribution](https://github.com/open-telemetry/opentelemetry-collector-releases/releases/tag/v0.167.0) on `PATH`.
- Keep real data out of this example. The probe skips local masking on purpose.
- The worker logs only an HTTP status or an error category for a provider failure, so the provider's response body stays out of logs.
- If both the job and the trace export fail, the CLI reports only the job failure. Use the checker's delivery result to confirm the trace arrived.

## Last live run

15 December 2026, [verified code](https://github.com/getsentry/sentry-agent-tracing-examples/commit/b57bb4959adec42c60a3c2f9ac613e1df11e83a2). sentry 0.49.6, rig-core and rig-agent 0.47.2, otelcol-contrib 0.167.0. An independent run passed 3 of 3 live scenarios with the known gaps above. OpenRouter cost $0.000562. The raw export excluded the three seeded values on normal jobs. Hosted Sentry masked them in the separate probe. The model outage is offline only.

<details>
<summary>Traces from that run</summary>

| Scenario | Hosted Sentry | Spans stored | Model calls |
| --- | --- | --- | --- |
| `run` | [trace 1](https://sentry-developer-experience.sentry.io/explore/traces/trace/fd337bc289249c4482ce826d8410ffb8/), [trace 2](https://sentry-developer-experience.sentry.io/explore/traces/trace/71924aa5eb23bfb9cd68e3590d00747e/) | 10 | 4 |
| `tool-failure` | [trace 1](https://sentry-developer-experience.sentry.io/explore/traces/trace/0136522c416d050294b269554181f4ed/) | 5 | 2 |
| `scrub-probe` | [trace 1](https://sentry-developer-experience.sentry.io/explore/traces/trace/b59bccbfc3e28834607a88f383dc1708/) | 5 | 2 |

</details>

## Run it for real

Run the launcher with your own keys and `otelcol-contrib` on `PATH`. Model calls go to OpenRouter. The Collector needs your project's OTLP traces endpoint and its `x-sentry-auth` header value, described in the [OTLP traces docs](https://docs.sentry.io/concepts/otlp/direct/traces/).

```sh
cd examples/background/rust-rig
cargo build --locked
export SENTRY_DSN=<your project DSN>
export OPENROUTER_API_KEY=<your OpenRouter key>
export OTEL_EXPORTER_OTLP_TRACES_ENDPOINT=<your OTLP traces endpoint>
export OTEL_EXPORTER_OTLP_TRACES_HEADERS="x-sentry-auth=<your x-sentry-auth value>"
node scenario.mjs run
```

The worker prints one line per code. [`.env.example`](.env.example) lists the same variables.
