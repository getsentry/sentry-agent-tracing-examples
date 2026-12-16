# Stock checks with Google ADK and Go

## What it is

A worker checks a stock code with a local inventory tool. Each job gets its own session and trace. The worker records conversation text only in development.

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

Pending independent verification.
