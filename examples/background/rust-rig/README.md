# Warehouse dispatch with Rig and Rust

## What it is

A dispatch worker asks a local tool which warehouse bay holds each item. The app exports spans through an OpenTelemetry Collector on loopback. The Collector masks synthetic contact and payment details before forwarding spans.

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

## Last live run

Pending independent verification.
