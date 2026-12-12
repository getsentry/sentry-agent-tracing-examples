# The checker

**Status:** implemented in Wave 0, 2026-12-06.

One tool, `tools/checker/`, checks every cell in every language:

1. It plays a cell's scenarios through the cell's real entry point.
2. It captures everything the cell's SDK sends, from outside the process.
3. It evaluates the row's [contract](contracts.md) and the cell's [privacy patterns](privacy.md) against that capture.

It never reads app code and never hooks into an SDK, so a JS cell and a Rust cell are judged the same way. It is a TypeScript project on Node 24 with its own `pnpm-lock.yaml`, like the cells.

## Three layers of checks

Each layer catches a different source of breakage, so none of them replaces another.

| Layer | Catches | Model | Sentry | Slack, GitHub and other services | Runs | Cost |
| --- | --- | --- | --- | --- | --- | --- |
| **1. Emulated check** (`--mode emulated`) | Our code, or the cell's SDK or framework, sending the wrong telemetry | [emulate](https://github.com/vercel-labs/emulate): Vercel Labs' local copies of real APIs, with scripted, deterministic replies | The checker's local receiver | emulate | In CI on each pull request and each push to `main`, for the cells it touches (every cell when `tools/checker/` changes); and every local check | $0, offline, no keys |
| **2. Live run** (`--mode live`) | A real model or real Sentry acting differently from the fakes: real tool calls and usage, spans Sentry drops, or stores without what a user needs | Real, through OpenRouter | A real Sentry project, forwarded and read back | emulate, exactly as in layer 1 | Before a cell lands; when the cell's Sentry SDK or framework version changes; weekly, for model or Sentry changes nobody announced | Model tokens; each run prints its cost |
| **3. Install check** | The setup a user copies, such as a GitHub workflow or a Slack app manifest, no longer working against the real service | Real | A real Sentry project | The real service, in a sandbox with no people in it | Before a cell lands; when those setup files or the framework version change; monthly | Model tokens, plus the service's own |

**The rule:** a live run uses the real model and the real Sentry, and fakes everything else. Slack, GitHub and every other outside service stay on emulate exactly as in emulated mode, so a live run posts nothing anywhere a person reads and needs no keys but `OPENROUTER_API_KEY`, `SENTRY_DSN` and `SENTRY_AUTH_TOKEN`. The exception is a `ci: live-only` cell, such as Vercel Board or `coding-factory`: emulate has no copy of what it shows, so its live run uses the real services.

Demos and workshops use the "Run it for real" section of the cell's README, which points the cell at the real services. The install check is what keeps that path working.

All three layers run the same app code. The only difference is the base URLs in the environment.

```text
 scenario command ──► cell (real app, real SDK, real framework)
                        │ model / Slack / GitHub calls       │ SDK output
                        ▼                                    ▼
          emulated: emulate (AI, Slack, GitHub)     local receiver (envelopes + OTLP)
          live:     pass-through → OpenRouter;      live: receiver forwards to the real project,
                    emulate (Slack, GitHub)               then reads it back
                                                             │
                                  contract + privacy checks ◄┘ ──► results.json
```

## 1. Local receiver: a stand-in for Sentry ingest

An HTTP server on a free local port. In both modes the checker sets `SENTRY_DSN` to `http://public@127.0.0.1:<port>/<run-id>`, so every SDK sends to it unchanged. For Go and Rust cells it also sets `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` to the full route `http://127.0.0.1:<port>/api/<run-id>/integration/otlp/v1/traces` and `OTEL_EXPORTER_OTLP_TRACES_HEADERS` to `x-sentry-auth=sentry sentry_key=public`, because an OTLP exporter posts to the URL it is given and does not derive a path from a DSN. A cell that sends through its own OpenTelemetry Collector, such as `background/rust-rig` with its redaction processor ([privacy pattern 4](privacy.md)), keeps the app pointed at the Collector, and the checker sets these two values on the Collector's exporter instead, so the receiver sees spans after redaction. In live mode the receiver also forwards each request, after copying it, to the cell's real project, rewriting the key and project id. The checker sees exactly what Sentry received.

It accepts:

- **`POST /api/<project>/envelope/`:** Sentry envelopes, gzip or brotli encoded. It keeps these item types:
  - `transaction`, with its spans
  - `span`: the streamed `span.v2` items that JS 11 and Python 3 send by default
  - `event` (errors)
  - `log`
  - `check_in`
- **`POST /api/<project>/integration/otlp/v1/traces`:** OTLP/HTTP traces, protobuf or JSON, from the Go and Rust cells. Like Sentry's ingest, it derives the op as `gen_ai.<gen_ai.operation.name>`.

Each item is written as one JSON line to `runs/<cell>/<scenario>/capture.ndjson`, with the raw bytes kept next to the normalized form. The `seeded-values-absent` privacy check searches the raw bytes.

**Starting code.** The envelope parsing is copied from [getsentry/testing-ai-sdk-integrations](https://github.com/getsentry/testing-ai-sdk-integrations) at `679dea2` (2026-11-24, MIT). It already reads transactions and `span.v2` items. Errors, logs and OTLP are new. [Spotlight](https://github.com/getsentry/spotlight) is not used as the receiver because it has no OTLP route (4.12.2, 2026-12-04). Cells may still turn on `SENTRY_SPOTLIGHT` so a person can watch a run.

## 2. emulate: the outside world in CI

[vercel-labs/emulate](https://github.com/vercel-labs/emulate):

- **Status:** Apache-2.0; v0.15.0 released 2026-11-26; 3.64M npm downloads from 2026-11-04 to 2026-12-03.
- **What it does:** runs local, stateful copies of real services. It is not a mock library inside the process: the app's own SDK makes real HTTP calls to it.

What the cells use:

| emulate service | Covers | Cells |
| --- | --- | --- |
| **AI** (`@emulators/ai`, since 0.14.0, 2026-11-18) | Chat Completions, Responses, Anthropic Messages, Gemini, the AI Gateway protocol; streaming, tool loops, structured output, reasoning, refusals, errors, stream faults. Decision APIs for OpenAI, Gemini, TypeSafe Jev and OpenRouter (0.15.0). | every cell |
| **Slack** | `chat.postMessage` with threads and DMs, `conversations.*`, users, and event callbacks signed with Slack's signature scheme | `channel-bot/*` |
| **GitHub** | repos, pull requests, review comments, reviews, issues | `background/js-flue` |
| **Vercel** | projects, deployments, env vars. No Board. | — |

**How a scenario uses it.** Each cell keeps `emulate.yaml` with one rule set per scenario. A rule matches on model, format, tools or message text, and replies with text, tool calls, decisions or an error. Rules run in order, and `times:` limits how often one fires. The checker loads the scenario's rules with `PUT /_ai/rules` before each run.

`strict: true` is always on: a request with no matching rule fails with a 400 that prints the missing rule as YAML. The cell author pastes that rule in and edits the reply. To write rules quickly, run the scenario once live and copy the real model's tool calls into the rules.

**Why emulate and not recording real replies.** We first planned our own proxy that records real model replies and replays them. emulate is better for this repo, for four reasons:

1. It is maintained by Vercel Labs and covers Slack and GitHub as well, which the recorder could not.
2. Scripted tool calls come in a fixed order. Recorded replies break whenever a framework puts a timestamp or id into a prompt.
3. Every provider SDK in every language reaches it with only a base-URL change.
4. Usage numbers are returned on every reply (estimated at one token per four characters), so token checks still run.

What we give up: replies are scripted, not real model output. That is acceptable because the thing under test is the telemetry, not the model, and every cell still passes a live run against real models before it lands.

**What emulate does not cover, and what we do:**

| Missing | Affects | Plan |
| --- | --- | --- |
| Embeddings: returns 404 in 0.15.0 | `rag/*` cells | A custom emulator in `tools/checker/emulators/embeddings.ts`, using emulate's `defineEmulator`. It returns fixed vectors from a hash of the input, and usage `{ prompt_tokens }`. About 50 lines. |
| Mistral's own API shape | `mistral-support` (kept outside the matrix) | Its live runs already go through OpenRouter ([#28](https://github.com/getsentry/sentry-agent-tracing-examples/pull/28)). In CI, point the Mistral SDK's server URL at emulate's Chat Completions route; if the shapes differ, add a custom emulator. Checked in W0. |
| Vercel Board | `multi-agent/js-board` | That cell is live-only (below) |
| OpenRouter-only request fields (`provider.zdr`, `data_collection`) | privacy pattern 2 | emulate accepts and ignores unknown fields. The checker reads the request emulate recorded (`GET /_ai/calls`) and asserts the field was sent. |

**Not used:** eve's `mockModel()` and the AI SDK's `ai/test` mock models. They skip the provider SDK and HTTP entirely, so Sentry's integrations never fire, and traces show a fake model name. They are fine inside a cell's own unit tests, but not for contract checks.

## 3. Live mode

```text
pnpm --dir tools/checker check <cell> --mode live
```

- **Model access:** real OpenRouter (`OPENROUTER_API_KEY`). The checker points `MODEL_BASE_URL`, and the base-URL variable of each provider listed under `upstreams` in `example.yaml`, at a pass-through in the receiver. It forwards each request to the real provider and records it, so live runs get the same recorded-call checks and the same spend cap as emulated ones. A provider that reports no cost in its response is priced from its usage and the model's list price. Requests use `provider: { data_collection: "deny" }`, `temperature: 0`, and a `seed` where the model supports it.
- **Other services:** the checker starts emulate for every service under `emulate:` in `example.yaml` except `ai`, seeds it from `emulate.yaml` (the `slack:` and `github:` blocks), restores that seed before each scenario, and sets the same base URLs as in emulated mode (`SLACK_API_BASE_URL`, `GITHUB_API_URL`). An `upstreams` entry named after a service (`slack`, `github`) points at the same emulator in both modes, and only model APIs go through the pass-through. Their calls are recorded with the model calls. Strict mode does not apply: no model rules are loaded. A `ci: live-only` cell gets no emulate.
- **Never send `X-OpenRouter-Cache: true`.** A cache hit reports zero tokens.
- **Spend cap:** the pass-through adds up the cost of each response and refuses every request after the total passes `--max-cost` (default $1), with an HTTP 402 the run reports as `blocked`. The pass-through lets at most 4 model calls be in flight at once, so a runaway loop costs at most the cap plus the 4 calls that were in flight when the total crossed it. Cost is `usage.cost` plus `usage.cost_details.upstream_inference_cost`: with a key that uses the team's own provider keys (BYOK), OpenRouter reports `cost: 0` and the real price only in the second field (seen on a live call, 2026-12-05).
- **Sentry:** the org `sentry-developer-experience`, where the current demos already send. Each cell has its own project:
  - migrated cells keep their demo's project: `storefront-commerce`, `slack-agent-eve`, `github-harness-flue`
  - a new cell gets a project named after its path, such as `chat-python-pydantic-ai`, created when the cell is built

  The SDK sends to the receiver, which forwards to the project's DSN. It rewrites the envelope header's `dsn` and `trace.public_key` to the project's, because Relay drops every span as `missing_dsc` when the trace header carries the receiver's key (seen on a live run, 2026-12-09). Sentry answers 200 before it drops anything, so after each scenario the `live-sentry-readback` check reads back what a user would see for each AI trace, through the Sentry API (`GET /api/0/organizations/<org>/events/`, with `SENTRY_AUTH_TOKEN`). It fails unless Sentry stored all four parts, and names the part that failed:
  - **spans:** every captured span of each AI trace, by span id
  - **model-calls:** every model-call span, by the rules of `model-calls-complete` ([contracts](contracts.md)) on what Sentry stored: a provider and a request model; for a call with ok status also a response model, input tokens above 0, output tokens above 0 unless it is an embeddings call, and a cost above 0 (`gen_ai.cost.total_tokens`, which Sentry computes)
  - **conversations:** every pair of trace and `gen_ai.conversation.id` on the captured AI spans, the spans `conversation-on-ai-spans` requires it on
  - **errors:** every captured error event, by event id, on the trace it was sent with (`dataset=errors`). An event captured without an event id or a trace id fails
- **Credentials:** `pnpm --dir tools/checker live <cell>` fetches them and then runs the check above, so nobody has to paste a key:
  - `OPENROUTER_API_KEY` comes from the 1Password Environment **Agent Tracing Examples**, in the `sentry.1password.com` account. It's a copy of the item "OpenRouter API Key - Agents Playground". To rotate it, run `op environment secret edit OPENROUTER_API_KEY - --environment aorges2f7xdq5iap7juiaaad4q` with `{"value": "..."}` on stdin.
  - `SENTRY_DSN` and `SENTRY_AUTH_TOKEN` come from the logged-in [`sentry` CLI](https://cli.sentry.dev/), for the cell's `sentry-project` in `example.yaml`.

  A variable that is already set wins, so anyone without access to that Environment can export their own. An agent that needs the key runs this command; it does not ask for the key.
- **Where it runs:** on a maintainer's machine. The repo has no GitHub secrets (checked 2026-12-05), so there is no scheduled `live` workflow in CI, and the weekly run is part of the [`maintain`](#8-keeping-cells-honest) pass. A cell whose owner runs nothing locally (such as `coding-factory`) may run `--mode live` manually through `workflow_dispatch` on a GitHub Actions runner with repository secrets, with the app still running next to the checker. That run needs two repository secrets: `OPENROUTER_API_KEY`, and `SENTRY_AUTH_TOKEN` from the internal integration **Agent Tracing Examples CI** in the Sentry org (scopes `org:read`, `project:read`, `event:read`; never a person's own token, since anyone who can push a branch can read repository secrets). The workflow looks up each cell's DSN from its `sentry-project` with that token, so every cell sends to its own project, as a local run does.
- **Output:** the run's cost and the trace and conversation links in Sentry.

The cell's `README.md` records the last live run: date, SDK version, result, cost, and links. A cell lands only after one passing live run.

## 3a. Install check

The live run proves the telemetry with the third-party services faked. The install check proves the part a user sets up by hand: the files they copy from the cell, such as a GitHub workflow or a Slack app manifest, run against the real service, in a sandbox with no people in it (a test Slack workspace, a test GitHub repository), with the real model and the real Sentry project. It runs before a cell lands, when those setup files or the cell's framework version change, and monthly, as part of the `maintain` pass. A cell with nothing a user copies beyond `.env.example` has no install check.

Each cell's install check comes with that cell; the cell README records the last one next to its last live run.

## 4. Two CI levels, so CI never blocks a showcase

Some workflows a showcase needs have no emulator, such as a Vercel Board swarm across deployments, so they can't run in CI. Those cells still belong in the repo. So each cell declares its level in `example.yaml`:

| `ci:` | Runs on every pull request | The contract is checked by |
| --- | --- | --- |
| `emulated` (default) | install, build, ledger lint, then the contract against emulate | CI, every pull request |
| `live-only` | install, build, ledger lint | the live run, against the real services, started by hand on a maintainer's machine, and recorded in the README |

**What blocks a merge:**

1. The changed cell does not install or build.
2. The ledger lint fails: a Sentry line has no marker. A new cell can use the status `todo` on an entry while it is in progress. The wave review catches leftover `todo`s; CI does not.
3. A check that passed on `main` now fails in a changed cell. That is a regression.

**What never blocks a merge:**

- A new cell's failing checks. They are posted as a table on the pull request, and the cell lists them as expected failures before its wave is closed.
- An expected failure that now passes, for example after an SDK bump. It is posted as a "remove the workaround" notice on the pull request, and the weekly run turns it into an issue in this repo.
- A `live-only` cell's contract.
- Anything that needs a secret, so pull requests from forks run fully.

## 5. Runner

```text
pnpm --dir tools/checker check <cell> [--scenario <name>] [--mode emulated|live]
```

1. Starts the receiver. In emulated mode it starts emulate (AI plus whatever `example.yaml` lists) and the custom emulators; in live mode, emulate for everything `example.yaml` lists except AI, unless the cell is `live-only`.
2. Runs `doctor` (below), install and run parts. A failing doctor stops the run before any scenario plays.
3. Runs each scenario command from the cell directory, with the environment set. A server cell's command starts the server, waits until it is usable (it answers a real request, not just a health check), drives it, and stops it.
4. Waits for the scenario command to exit, then until no new item has arrived for 2 seconds.
5. Confirms the scenario happened, from evidence outside the SDK: the scenario command exited 0, and at least one model call was recorded (by emulate's `GET /_ai/calls`, or by the live pass-through). If not, every check in that scenario is `inconclusive` and `doctor` runs again. An empty capture is then a result, not a missing run. In the opted-out scenario of [privacy pattern 6](privacy.md), only the privacy checks run, because an empty capture is what `opted-out-sends-nothing` expects; the contract checks run on its opted-in partner scenario.
6. Evaluates the contract and the privacy checks, and applies `expected-failures`.
7. Writes `runs/<cell>/<scenario>/results.json` and prints a table of check id, result, and the spans involved. `runs/` is the evidence: cleanup stops what the run started and leaves `runs/` in place.

**`doctor <cell>`** is a read-only check that answers "is this run worth looking at?". It has two parts.

- **Install part,** which runs alone with no scenario and no emulate:
  - the cell installs from its lockfile, and `example.yaml` parses, with every privacy `off` and `on` naming a scenario
  - the installed Sentry SDK version matches the lock
  - in the weekly `latest` job, which ignores lockfiles, the cell installs the newest versions instead, and doctor records the resolved Sentry SDK version in place of the two lockfile checks
  - the files under `baseline:` in `example.yaml` exist, and the cell reads `SENTRY_DSN` and `MODEL_BASE_URL` from the environment
- **Run part,** which `check` adds once it has started its servers:
  - the receiver is listening on this run's port
  - in emulated mode, emulate is up and holds this scenario's rules; in live mode, the pass-through is up
  - the cell's process gets `SENTRY_DSN` and `MODEL_BASE_URL` pointing at those

`check` runs both parts first, and the run part again after any failed or inconclusive scenario. A person or agent runs `doctor <cell>` alone when a result looks wrong.

**Request rules checked from the recorded calls.** In both modes the checker also reads the recorded model calls and fails the run when any request carries `X-OpenRouter-Cache`, or lacks `provider.data_collection: "deny"` on an OpenRouter route. That turns two rules from [Live mode](#3-live-mode) into checks.

`check --all` runs every `emulated` cell. CI runs one job per cell, so cells install in parallel.

The checker also reads sentry-conventions' attribute and op files, pinned by commit in `tools/checker/package.json`, for `no-deprecated-attributes` and the model-call op list.

## 6. CI jobs

| Job | Trigger | Runs | Blocks merge? |
| --- | --- | --- | --- |
| `ledger` | every pull request | `ledger lint`, `ledger report --check` | yes |
| `cell:<id>` | pull requests touching the cell or `tools/checker/` | install with locked versions, build; for `emulated` cells, `check --mode emulated`; uploads `runs/<cell>/` as a CI artifact | build: yes; checks: regressions only |
| `live` | before a cell lands; when its Sentry SDK or framework version changes; weekly. Local by default; `workflow_dispatch` with repo secrets only for cells whose owner runs nothing locally | `check --mode live` | no |
| `install` | before a cell lands; when its setup files or framework version change; monthly. Local, like `live` | the cell's [install check](#3a-install-check) | no |
| `latest` | weekly | every `emulated` cell with dependencies updated to latest, ignoring lockfiles. A failure, or an expected failure that now passes, opens or updates one issue per cell in this repo. | no |
| `upstream-watch` | weekly | reads each ledger `tracking` link, read-only; opens a pull request here for closed upstream items | no |
| `metrics` | weekly, after `latest` | `ledger report`; opens a pull request here when tables or `metrics.csv` change | no |
| `maintain` | by hand, with `--max-cost` | see [Keeping cells honest](#8-keeping-cells-honest) | no |

No scheduled job spends model money: the weekly and monthly runs happen in the `maintain` pass, by hand. A scheduled run would need repo secrets and a capped key; revisit after W1, when each cell's README shows what one live run costs.

## 7. The checker's own tests

These follow the repo's testing rules: test normal use against the real thing, with as few tests as possible.

1. **One end-to-end test:** run the checker against `chat/js-ai-sdk` in emulated mode, and compare `results.json` with the known result.
2. **Every required check has been seen failing.** A check that has never failed proves nothing. For each required check, at least one real capture makes it fail: either a cell whose gap is `visible` already fails it, or a checked-in real capture with one field changed does. No hand-built span trees.
3. **One test per wire format, on real captured data:** check in one real `capture.ndjson` from each of these, and compare each with known results. This catches a parser break on the formats the SDKs actually send.
   - a JS 11 live run (`span.v2`)
   - a Python 3 live run
   - a Laravel live run (transaction)
   - a Go or Rust live run (OTLP)
4. **One replay of the live readback:** the Sentry API's real answers to the readback of one live `chat/js-ai-sdk` run, checked in, are served back to `live-sentry-readback`. It passes on them, and fails when one model call's provider or one span is removed.

There are no unit tests of single checks and no hand-built span fixtures.

Cases skipped as rare, per the testing rules. Each can be added when it happens:

- envelopes larger than the SDK default limits
- OTLP over gRPC (every exporter used here supports HTTP)
- a cell that sends to two DSNs
- clock skew between processes in the `channel-bot` restart scenario

## 8. Keeping cells honest

A cell's proof goes stale when the cell, its SDK or its framework changes, when the model or Sentry changes without notice, and when `emulate.yaml` drifts from what a real model does. The `maintain` pass catches that. It is run by hand, with `--max-cost`, because live runs cost money:

1. **Pick the cells.** For live runs: every cell whose files changed since the commit recorded with its last live run, or whose locked SDK or framework version changed, and every cell once a week. For install checks: every cell whose setup files or framework version changed since its last install check, and every cell once a month. Changes to the cell's `README.md` alone don't count, because recording a run edits it.
2. **Run each one.** Diff the real model's tool calls in `calls.json` against `emulate.yaml`, then run emulated: strict mode prints any request no rule covers. A `live-only` cell has no emulated run.
3. **Sort each finding:**
   - **drift:** `emulate.yaml`, the README or a ledger `since` date is out of date. Fix it in the pass.
   - **harness gap:** the checker can't drive or read something that works. Fix it in `tools/checker/`, then rerun.
   - **broken cell:** the app or the SDK misbehaves. Open an issue in this repo. The pass never edits a doc or an expected failure to hide it.
4. **End each cell as `clean`, `changed` or `blocked`,** and ship at most one pull request for the whole pass.
