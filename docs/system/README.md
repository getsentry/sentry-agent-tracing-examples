# The examples system

**Status:** Wave 0 built 2026-12-06 (`tools/checker/` and `examples/chat/js-ai-sdk/`). The reasons behind each rule are in [`../examples-prd.md`](../examples-prd.md).

**Ownership:** this folder belongs to the examples-system work. Other work in this repo, such as the software factory example, builds to these rules. To change a rule, propose the change, for example in a pull request description. Do not edit these files directly.

## What this repo is for

It shows how Sentry traces many different kinds of AI agents, in every language that has a route for agent spans into Sentry. Languages without one are listed in [`coverage.md`](coverage.md) as planned columns. Each example uses as little Sentry code as possible. Every extra Sentry line is written down, along with the reason it was needed.

## Words used in these docs

| Word | Meaning |
| --- | --- |
| **Row** | A kind of agent, such as a chat assistant inside a web app or a Slack bot. Each row has its own expected trace shape. |
| **Column** | A language and its Sentry SDK: `js`, `python`, `laravel`, `php`, `go` or `rust`. `dotnet` and `ruby` are proposed; the rest are planned in [`coverage.md`](coverage.md). |
| **Cell** | One example app: one row built in one column, on one agent framework. Example: `examples/chat/js-ai-sdk`. |
| **Baseline** | The Sentry setup that does not count as manual work: init with a DSN, turning on traces and logs, and the documented preload or framework hook. See [`baseline.md`](baseline.md). |
| **Manual item** | Any Sentry-related code or config beyond the baseline. Each one needs a marker in the code and an entry in the cell's ledger. |
| **Ledger** | One file per cell, `sentry-manual.yaml`, listing every manual item with its reason and owner. See [`ledger.md`](ledger.md). |
| **Trace contract** | Checks that what an SDK sends must pass for a row: span tree, agent names, conversation ids, error status, tokens. See [`contracts.md`](contracts.md). |
| **Scenario** | A scripted use of a cell through its real entry point, such as "two turns in one chat" or "a tool fails". The checker runs scenarios. |
| **Checker** | One tool for all cells. It plays a scenario, captures everything the SDK sends, and checks it against the contract. See [`checker.md`](checker.md). |
| **emulate** | [vercel-labs/emulate](https://github.com/vercel-labs/emulate): local copies of the model APIs, Slack and GitHub, with scripted replies. CI runs every cell against it, offline and free. |
| **Live run** | The same scenario against a real model through OpenRouter and a real Sentry project, with Slack, GitHub and every other service still on emulate, except in a `live-only` cell. Every cell passes one before it lands. |
| **Install check** | The files a user copies from a cell, such as a GitHub workflow or a Slack app manifest, run against the real service in a sandbox with no people in it. See [`checker.md`](checker.md#3a-install-check). |
| **Privacy pattern** | One of the real-world ways apps limit what reaches Sentry, such as "no content in production". See [`privacy.md`](privacy.md). |
| **Gap** | Something the contract needs that the SDK, the agent framework or the Sentry product does not provide. |

## Repo layout

```text
docs/
  examples-prd.md        why the system looks like this
  system/                the rules (this folder)
  research/<date>/       dated evidence behind the PRD
examples/
  <row>/<column>-<framework>/
    example.yaml         the cell's manifest
    sentry-manual.yaml   the cell's ledger
    emulate.yaml         scripted replies for each scenario (emulated mode)
    README.md            the cell's proof page (sections below)
    ...app code...
tools/
  checker/               the checker and the ledger tools (its own pnpm project)
```

Each cell is self-contained: it has its own lockfile and installs alone, as the current demos do. There is no workspace root.

## Naming

- **Row ids:** `chat`, `multi-agent`, `background`, `channel-bot`, `rag`, `mcp`, `classifier`. The factory work owns the `coding-factory` row.
- **Cell directory:** `<column>-<framework>`, lowercase kebab-case. Examples: `js-ai-sdk`, `python-openai-agents`, `laravel-ai`, `go-adk`, `rust-rig`.
- **Agent names** (`gen_ai.agent.name`): fixed, lowercase kebab-case, and listed in `example.yaml`. Example: `support-router`, `billing-agent`.

## The manifest: `example.yaml`

```yaml
row: chat
column: js
framework: ai-sdk                  # the agent framework, or "raw-client"
sentry-project: storefront-commerce # the project its live runs send to
sdk: "@sentry/nextjs"              # the Sentry package the baseline uses
agents: [shopping-assistant]       # every gen_ai.agent.name the cell may emit
entry: http                        # http | webhook | cli | queue | cron | mcp
baseline: [instrumentation.ts, sentry.server.config.ts, sentry.edge.config.ts, instrumentation-client.ts, next.config.ts]
                                   # the files that hold the column's baseline (baseline.md); the ledger lint reads them
scenarios:                         # name -> the command that plays it through the real entry point
  two-turns: { run: pnpm scenario two-turns, turns: 3 }
  tool-failure: { run: pnpm scenario tool-failure, turns: 1 }
  provider-error: { run: pnpm scenario provider-error, turns: 1, modes: [emulated] }  # needs a scripted 500
  zdr-tenant: { run: pnpm scenario zdr-tenant, turns: 1 }
  regular-tenant: { run: pnpm scenario regular-tenant, turns: 1 }
ci: emulated                       # emulated | live-only (see checker.md)
emulate: [ai]                      # emulate services the cell needs: ai, slack, github
upstreams:                         # every outside HTTP API the cell calls, and the env var holding its base URL
  openrouter: { env: MODEL_BASE_URL, url: https://openrouter.ai/api/v1 }
privacy:                           # privacy patterns this cell shows (see privacy.md)
  - pattern: per-customer-opt-out
    off: zdr-tenant                # both must be scenarios above
    on: regular-tenant
    seeded: ["jane.doe@example.com"]
expected-failures:                 # contract checks known to fail; each points to a ledger entry
  - check: agents-named
    ledger: no-agent-name
```

## Environment

| Variable | Used for |
| --- | --- |
| `SENTRY_DSN` | Where the SDK sends data. The checker always points it at its local receiver; in live mode the receiver forwards to the cell's project in the `sentry-developer-experience` org. |
| `SENTRY_ENVIRONMENT` | Optional. |
| `OPENROUTER_API_KEY` | Model access, the default for every cell. |
| `MODEL_BASE_URL` | Base URL of the model API, default `https://openrouter.ai/api/v1`. Every cell must read it, so the checker can point it at emulate, or at its recording pass-through in live mode. A cell that calls a provider directly reads that provider's standard variable instead (for example `OPENAI_BASE_URL`, `ANTHROPIC_BASE_URL`) and lists it under `upstreams`. |
| `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`, `OTEL_EXPORTER_OTLP_TRACES_HEADERS` | Go and Rust cells that send OpenTelemetry spans to Sentry's OTLP endpoint. |

**Content capture.** Cells keep each SDK's default for recording prompts and replies, and read no environment variable for it. Changing it is a manual item, or one of the [privacy patterns](privacy.md). The defaults per SDK are in [`baseline.md`](baseline.md).

**Model access.** Real inference goes through OpenRouter: Chat Completions, Responses, Anthropic Messages at `https://openrouter.ai/api`, embeddings, and its own decisions routes. Live runs send `provider: { data_collection: "deny" }`.

A cell calls another provider directly only when the thing it shows needs an API OpenRouter does not serve. The one known case is OpenAI-shaped `decisions.create` (`/v1/decisions`), which the OpenAI and Google SDK integrations turn into `gen_ai.decide` spans. Vercel AI Gateway serves it. The cell lists the provider under `upstreams` and its key in `.env.example`. See [`coverage.md`](coverage.md) for every provider and integration in use.

## Adding a cell

Each step ends on a check. Go to the next step only when the check is green.

| # | Step | Done when |
| --- | --- | --- |
| 1 | Pick a row and a column from the matrix in the PRD. A cell outside the matrix needs a short case in its pull request description. | The cell's path is in the PRD's cell table, or the PR says why not. |
| 2 | Create `examples/<row>/<column>-<framework>/` with the app, `example.yaml` (including `ci:` and `baseline:`), `.env.example` and a `README.md` with the sections below. A cell that can't run against emulate (Vercel Board) sets `ci: live-only` now. | The cell installs alone from its own lockfile. |
| 3 | Set up Sentry with the baseline for the column ([`baseline.md`](baseline.md)) and nothing else. | `doctor <cell>` passes its install part ([`checker.md`](checker.md#5-runner)). |
| 4 | Write the row's scenarios ([`contracts.md`](contracts.md)), with the number of turns each plays. Each is a command that drives the real entry point: an HTTP request, a webhook, a CLI run, a queued job or an MCP call. A scenario that needs a scripted failure, such as `provider-error`, sets `modes: [emulated]`. | Each scenario that can run live has run live once and exited 0. |
| 5 | `emulated` cells only: write `emulate.yaml` from those live runs, copying the real tool-call sequence into emulate rules, plus the scripted failures. | `check --mode emulated` reports no strict-mode misses. |
| 6 | Run the checker: `pnpm --dir tools/checker check examples/<row>/<cell>`, in emulated mode, or live for a `live-only` cell. | Every check that applies is pass or fail. None is inconclusive. |
| 7 | Add the privacy patterns the matrix assigns to the cell ([`privacy.md`](privacy.md)). | Their checks pass, both the "off" and the "on" half. |
| 8 | For each failing check, add a workaround or leave the gap visible ([`ledger.md`](ledger.md) says which). Mark every Sentry line beyond the baseline and write its ledger entry. | Every failing check is under `expected-failures` with a ledger entry. |
| 9 | Run `pnpm --dir tools/checker ledger`. | The lint passes and the root tables are regenerated. |
| 10 | Prove it live: someone who did not write the cell runs `--mode live` from the cell README alone, against real OpenRouter and the cell's Sentry project, with other services on emulate (or real, for a `live-only` cell). A cell with setup files a user copies also passes its [install check](checker.md#3a-install-check). | They post `PASS`, `PASS+NOTES` or `FAIL` on the PR with the results table and Sentry links. The README's live-run record has the date, the cell's commit, the SDK version, the result, the cost and the links. |

A live run proves the commit it ran on. Once the cell changes after that commit, the proof is stale until the `maintain` pass reruns it ([`checker.md`](checker.md#8-keeping-cells-honest)).

## The cell README

Every cell README has these sections, in this order. The verifier in step 10 works from this page alone, so it is the test of whether the README is complete.

- **What it is:** the row, the framework, and what a user does with it, in two or three sentences.
- **Scenarios:** each scenario's name, what it plays, and the command that runs it.
- **Entry points:** every way into the app: route, webhook, command, queue, MCP tool. A scenario through one entry point proves only that one.
- **Driving it:** for each scenario, the exact command and the end state that proves it worked: what the capture holds, and what to open in Sentry.
- **Gaps:** the expected failures and the ledger entries behind them.
- **Gotchas:** what a first-time runner trips on: setup order, slow starts, accounts it needs.
- **Last live run:** date, commit, SDK version, result, cost, Sentry links.
- **Run it for real:** how to run the cell against the real services, for a demo or a workshop. A cell with no outside service but the model and Sentry can skip it.

## Rules and what enforces them

A rule held only by these docs breaks the first time an agent misses it. Each rule here has a check, or is marked as having none yet. A "none yet" row is a candidate for a check.

| Rule | Enforced by |
| --- | --- |
| Drive the real entry point | `turn-is-one-trace`: the trace root must be the cell's entry kind |
| Every Sentry line beyond the baseline is marked | The ledger lint |
| Read the model base URL from the environment | emulated CI runs offline with strict mode, so a hard-coded URL fails |
| Never send `X-OpenRouter-Cache`; always send `data_collection: "deny"` | The recorded-call check in [`checker.md`](checker.md#5-runner) |
| A check can't pass on an empty capture | The `inconclusive` result in [`contracts.md`](contracts.md) |
| Privacy patterns don't pass by recording nothing | `content-on-elsewhere` and `opted-in-sends` |
| Every required check can fail | The checker's own tests ([`checker.md`](checker.md#7-the-checkers-own-tests)) |
| The cell README is complete | The step 10 verifier, who uses only the README |
| The live proof is current | None yet. `maintain` finds stale cells by hand. |
| Contract tables here match the checker | `pnpm --dir tools/checker contracts generate --check`, run in the `ledger` CI job |
