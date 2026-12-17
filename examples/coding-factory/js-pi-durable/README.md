# Coding factory on Cloudflare Durable Objects with pi-durable

This is the `coding-factory/js-pi-durable` example. The same code runs the deployed Coding Factory at `https://factory.sentry.new`.

## What it is

A Sentry issue fires its hand-off alert, or someone assigns it to the factory's team. Sentry sends a signed webhook to the factory. The `triager` agent decides whether the issue is actionable, the `fixer` writes and tests a fix in an isolated sandbox, the `reviewer` checks it, and a draft pull request opens on GitHub. Every attempt at one issue, including retries and restarts, appears in Sentry as one Conversation named after the issue's short ID, such as `CODING-FACTORY-FIXTURE-PROD-1`.

The factory is written in TypeScript on the `pi-durable` agent runtime, which runs each agent in a Cloudflare Durable Object. It is traced with `@sentry/cloudflare` 11.26.0. Each ticket passes through capacity-gated state machines for the three agents.

The tracing lesson is about work that is spread across many Durable Objects and that survives restarts. One webhook turns into calls between a Ticket object, three agent objects and a sandbox object, sometimes hours apart. This example shows how to carry a trace from one object to the next, tie each turn's traces together, and keep one Conversation per ticket.

Pick a path:

- **Run the scenarios offline.** Go to [Driving it](#driving-it). You need Node.js 24 or later, pnpm, Docker and `pgrep`. No credentials are needed. The first run builds a Linux amd64 sandbox image.
- **Check the code without Docker.** Go to [Check the code without Docker](#check-the-code-without-docker).
- **Copy only the Sentry setup.** Read [How tracing works](#how-tracing-works).
- **Test whether an agent can add the tracing.** Go to [Run the factory without tracing](#run-the-factory-without-tracing).
- **Deploy and operate the factory.** Go to [Run it for real](#run-it-for-real). You need a Cloudflare account, Sentry admin tokens, a GitHub App and model keys.

### Where the code is

| File | What it does |
| --- | --- |
| [`src/worker.ts`](src/worker.ts) | The Worker entry. It routes webhooks and the UI, and wraps every Durable Object class with Sentry. |
| [`src/runtime/ticket-object.ts`](src/runtime/ticket-object.ts) | The Ticket Durable Object, which saves each ticket's state and records its transitions |
| [`src/machines/ticket-machine.ts`](src/machines/ticket-machine.ts) | The ticket state machine |
| [`src/runtime/agent-object.ts`](src/runtime/agent-object.ts) | The base for the three agent Durable Objects that run pi-durable |
| [`src/agents/models.ts`](src/agents/models.ts) | The model and prices for each agent |
| [`src/runtime/sentry-source.ts`](src/runtime/sentry-source.ts) | The Sentry webhook source, which checks and decodes deliveries |
| [`factory.config.ts`](factory.config.ts) | The loops, repositories, rules and monitors of this deployment |
| [`src/sentry/`](src/sentry/) | All of the Sentry setup, described in [How tracing works](#how-tracing-works) |
| [`vite.config.ts`](vite.config.ts) | The build, with Sentry's Cloudflare Vite plugin |
| [`container/Dockerfile`](container/Dockerfile) | The sandbox image the agents run git, pi-env and Node tests in |
| [`alchemy.run.ts`](alchemy.run.ts) and [`sentry.run.ts`](sentry.run.ts) | The deployment stack and the production monitor stack |

These files exist only to check the example, and you can skip them when you adapt it: [`scenarios/`](scenarios/), [`emulate.yaml`](emulate.yaml), [`eval/`](eval/), [`scripts/strip-sentry.ts`](scripts/strip-sentry.ts), [`scripts/uninstrumented.ts`](scripts/uninstrumented.ts), [`example.yaml`](example.yaml) and [`sentry-manual.yaml`](sentry-manual.yaml).

### How tracing works

Once the Worker and its Durable Objects are wrapped, Sentry's Cloudflare SDK records these with no further code:

- a span for each Worker request and each Durable Object request, RPC call and alarm
- through its pi-durable integration, an `invoke_agent` span for each agent run, a `chat` span for each model call and an `execute_tool` span for each tool call
- logs, which v11 sends by default

To get the same base in your own Worker, make these changes:

1. Add `@sentry/cloudflare` to your dependencies and `sentryCloudflareVitePlugin()` to your Vite config, as [`vite.config.ts`](vite.config.ts) does.
2. Read the DSN from `SENTRY_DSN` and set `tracesSampleRate: 1`, as [`src/sentry/baseline.ts`](src/sentry/baseline.ts) does. The DSN selects the Sentry project that receives the factory's traces.
3. Wrap the Worker's default export with `Sentry.withSentry`, and each Durable Object class with `Sentry.instrumentDurableObjectWithSentry`. [`src/sentry/worker.ts`](src/sentry/worker.ts) defines both wrappers, and [`src/worker.ts`](src/worker.ts) applies them.

The factory adds four things beyond that base. Each is marked `sentry-manual: <id>` in the code and recorded in [`sentry-manual.yaml`](sentry-manual.yaml) with the reason.

- **Traces carry across objects.** `rpcTracePropagationBindings` in [`src/sentry/worker.ts`](src/sentry/worker.ts) lists the seven Durable Object bindings, so a call from one object to another continues the caller's trace. The Vite plugin finds them by itself only from a wrangler config, and this project has none. Ledger entry `trace-propagation-bindings`.
- **Webhooks always sampled.** The `tracesSampler` in the same file samples `/api/webhooks/sentry`, even when the incoming webhook's trace header says to skip sampling. Ledger entry `webhook-ignores-unsampled-parent`.
- **Each agent named.** An integration in the same file names each agent span and its children after its role, `triager`, `fixer` or `reviewer`, also after a restart. Ledger entry `agent-name-per-role`.
- **One Conversation per ticket.** A [conversation hook](src/sentry/conversation-id.ts), passed as `conversationCreated` in [`src/runtime/agent-object.ts`](src/runtime/agent-object.ts), stores the ticket key as pi-durable's provider session id. Sentry then sets it as `gen_ai.conversation.id`, which groups every attempt and restart. Ledger entry `conversation-id-hook`.

The factory also [records ticket transitions](src/sentry/telemetry.ts) as logs and metrics, and adds its own ticket attributes. These are app choices, listed in [Gaps](#gaps). You do not need them to get agent traces.

**Prompts and replies are recorded.** The factory keeps the SDK's default for content and reads no environment variable for it. So the agent spans can hold the issue details, stack traces and source code that the agents read or write. The board itself omits prompts, input hashes, raw logs and hints.

## Scenarios

The [checker](../../../docs/system/checker.md) runs [these scenarios](example.yaml) against local stand-ins. The Worker receives signed webhook requests in workerd. The agents run git, pi-env and Node tests in an isolated Docker container against a [small copy](scenarios/fixture/src/books.ts) of the [fixture](https://github.com/getsentry/coding-factory-fixture/blob/49def366e2a2b4b746dcfe3f31b36429e7340134/src/books.ts). GitHub and the Sentry issue API are local emulators. Sentry Local captures the SDK envelopes.

Run any scenario alone from the repository root after the [install step](#driving-it):

| Scenario | What it plays | Command |
| --- | --- | --- |
| `ticket` (2 turns) | A hand-off alert opens a ticket. The factory fixes it and opens a draft PR, which merges. The issue resolves, then a post-merge regression is handled on a new attempt. | `pnpm --dir tools/checker check coding-factory/js-pi-durable --scenario ticket` |
| `ticket-restart` (1 turn, emulated only) | Kills workerd and stops the sandbox in the middle of the `fixer`, restarts, and completes without repeating finished pushes, notes or PRs. The fixer reads a feature flag through pi, and both fixes run the scan before push. | `pnpm --dir tools/checker check coding-factory/js-pi-durable --scenario ticket-restart` |
| `stuck` (2 turns) | Hits the per-attempt budget cap and saves state in `stuck` with a note and a pushed branch. On reassignment it resumes in the same conversation. | `pnpm --dir tools/checker check coding-factory/js-pi-durable --scenario stuck` |
| `decline` (1 turn) | The `triager` declines an unactionable issue and posts the reason, without error status. | `pnpm --dir tools/checker check coding-factory/js-pi-durable --scenario decline` |
| `tool-failure` (1 turn) | A temporary Git hook in the sandbox rejects the first commit. The scripted fixer tries to submit before it commits, retries the commit and submits again. Both submissions appear in the trace. Only the second succeeds, and the first creates no Factory issue. | `pnpm --dir tools/checker check coding-factory/js-pi-durable --scenario tool-failure` |

The checker runs `pnpm scenario <name>` from this folder. That command works only under the checker, which supplies the local endpoints.

## Run the factory without tracing

This copy tests whether an agent can add Sentry tracing to a working factory. The factory still takes Sentry issues as input. The [generator](scripts/strip-sentry.ts) leaves out the SDK, the Vite plugin, the telemetry destination and the deployment files. It connects the existing observation hooks to [functions that emit nothing](scripts/uninstrumented.ts).

From the repository root, with the same prerequisites as the scenarios, run the [fixture test](eval/fixture.test.ts).

```bash
cell=examples/coding-factory/js-pi-durable
pnpm --dir tools/checker install --frozen-lockfile
pnpm --dir "$cell" install --frozen-lockfile
pnpm --dir "$cell" test:fixture
```

The test installs a fresh copy in a temporary directory, checks that no `@sentry/*` package is installed, and type-checks the app. Local emulators supply a signed hand-off, GitHub and scripted model replies. The Worker runs all three agents. In Docker, [the sandbox](scenarios/docker.ts) runs the proposed test on the fix, then restores the original pagination code and requires the test to fail. The scenario also plays a simulated merge, resolution and regression. No credentials or deployed stage are needed.

To keep a copy for evaluation, choose a new directory and run the generator yourself. It reads tracked files from the current checkout, so commit or stage new source files before you generate.

```bash
cell=examples/coding-factory/js-pi-durable
out="$(mktemp -d)/factory"
pnpm --dir "$cell" fixture "$out"
pnpm --dir "$out" install --frozen-lockfile
pnpm --dir "$out" test
```

The copy's tests exercise the application. The full ticket scenario uses the emulators that the parent repository's fixture test hosts.

## Entry points

- **`POST /api/webhooks/<source>`** ([src/worker.ts](src/worker.ts)). Each ticket source's webhooks go to that source ([src/seams/ticket-source.ts](src/seams/ticket-source.ts)), which checks and decodes them and hands them to the ticket. Sentry is the only source so far, at `/api/webhooks/sentry` ([src/runtime/sentry-source.ts](src/runtime/sentry-source.ts)). It checks `Sentry-Hook-Signature` on at most 256 KB of body, uses the `request-id` header as the delivery id, and decodes the delivery ([src/adapters/sentry-webhooks.ts](src/adapters/sentry-webhooks.ts)).
  - Issue created, assigned to the stage's team, resolved, ignored and reopened go straight to the issue's Ticket object.
  - A hand-off alert (`event_alert`) or a comment names the issue only by number. So it goes to that issue's Issue Inbox object, which looks up the short ID, the ticket key, and passes it on.
  - Issues from projects the stage doesn't watch are dropped.
  - Past the source, nothing knows where a ticket came from. Claiming, notes and status reads go back through the ticket's source, found from its key.
- **`GET /api/health`** returns only the stage name and setup state. The stage needs both providers to be ready for intake.
- **`GET /`** opens the [Effect UI](src/ui/main.ts). [The Worker](src/runtime/factory-ui.ts) serves the dashboard and accepts operator actions under `/api/factory`. Anonymous visitors can see whether sign-in is configured.

Production serves at `https://factory.sentry.new`. A preview stage `pr-<N>` serves at `https://coding-factory-pr-<N>.sentry-internal.workers.dev`.

## Driving it

This path runs all five scenarios offline. You need Node.js 24 or later, pnpm, Docker and `pgrep`. The sandbox runs Linux on amd64, and the first run builds [the sandbox image](container/Dockerfile). To reuse a local build, set `FACTORY_SANDBOX_IMAGE`. No credentials are needed.

1. Clone the repository and change into it.

   ```bash
   git clone https://github.com/getsentry/sentry-agent-tracing-examples.git
   cd sentry-agent-tracing-examples
   ```

2. Install the checker and the example. The example has its own lockfile, so install and run its own commands inside its folder, never at the repository root.

   ```bash
   pnpm --dir tools/checker install --frozen-lockfile
   pnpm --dir examples/coding-factory/js-pi-durable install --frozen-lockfile
   ```

3. Start Docker. Then run every scenario through the checker.

   ```bash
   pnpm --dir tools/checker check coding-factory/js-pi-durable
   ```

To run one scenario, add `--scenario <name>`, as the [Scenarios](#scenarios) table shows. For a result you did not expect, start with [doctor](../../../tools/checker/README.md#reading-a-run).

### What the trace holds

Each run writes `runs/examples/coding-factory/js-pi-durable/<scenario>/capture.ndjson`. In every scenario, look for these:

- Each turn has one webhook trace, whose root is the webhook request, and one or more agent-run traces. Each agent-run root carries the same `factory.delivery_id` as the webhook, and the checker joins them into one turn by that id.
- `invoke_agent` spans and their children carry `gen_ai.agent.name` set to `triager`, `fixer` or `reviewer`.
- Every AI span carries `gen_ai.conversation.id` set to the ticket key, `CODING-FACTORY-FIXTURE-PROD-1`, across attempts and restarts.
- Ticket spans carry `factory.ticket_key`, `factory.attempt`, `factory.ticket_state` and the other attributes listed under `ticket-attributes` in [`sentry-manual.yaml`](sentry-manual.yaml).

Each scenario also ends in its own state:

- `ticket` opens and merges a draft PR in the GitHub emulator, then handles the regression on a second attempt in the same Conversation.
- `ticket-restart` finishes after the crash without a second push, note or PR.
- `stuck` writes a transition log with `factory.ticket_state: stuck`, `factory.reason: run_fixer: change_submitted` and `factory.stop_reason: budget_spent`. The pause is not an error. The second turn resumes in the same Conversation.
- `decline` posts the triager's reason, without error status.
- `tool-failure` has two `execute_tool` spans for `submit_fix`, one with status `error` and one with status `ok`. The capture holds no Factory exception event. The failed span lacks `error.type`, as [Gaps](#gaps) describes.

In Sentry, open **Insights** > **AI Agents** for agent runs, and search **Explore** > **Conversations** for the ticket key. The maintainers' project is `coding-factory-js-pi-durable` in the `sentry-developer-experience` organization.

### Check the code without Docker

From this folder, check the Worker, the browser build and the state machines.

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm build
pnpm lint
pnpm test
pnpm exec vite build
```

The [Worker test](src/runtime/factory-ui.test.ts) exercises sign-in, setup and a signed issue delivery through to **Resume** and **Ignore** in workerd. External provider responses are local fixtures. No account or live agent is needed.

<details>
<summary>Lint and format rules</summary>

Run `pnpm format` to apply [RatStack's Oxfmt preset](https://github.com/joelhooks/rat-stack/blob/main/oxfmt.config.ts). The [formatter](oxfmt.config.ts) leaves recorded responses and the scenario checkout alone, so the planted bug stays at the lines in its stack trace.

`pnpm lint` checks formatting and runs [type-aware Oxlint](oxlint.config.ts) with [RatStack's Ultracite core and native rule settings](https://github.com/joelhooks/rat-stack/blob/main/oxlint.config.ts). Eight [rules adapted from Dillon Mulroy's anti-slop](https://github.com/nkzw-tech/oxlint-config/blob/main/quality/index.js) also catch chained casts, reflective access, lost type information and repeated array or object copies. The factory keeps its Sentry ledger comments.

Nine [RatStack Effect rules](tools/oxlint/anti-slop/UPSTREAM.md) check tagged data and errors, matching, error causes, service imports and operation spans. Use schema constructors and guards for tagged data. When an Effect operation turns a failure into a domain error, keep its original cause. The service import rule checks relative paths.

CI runs the same `pnpm lint` command. Every warning or error fails the check. Use `pnpm lint:strict` to run Oxlint alone.

</details>

## Gaps

One check is an expected failure, listed under `expected-failures` in [`example.yaml`](example.yaml).

| Check | Ledger entry | What happens | Draft or fix |
| --- | --- | --- | --- |
| `failed-tool-is-error` | `missing-tool-error-type` (visible, `missing: error.type`) | A failed pi-durable tool span has error status but no `error.type`. A missing error status still fails the check. | [`pi-durable-tool-error-type.md`](../../../docs/system/drafts/pi-durable-tool-error-type.md), [proposed fix](https://github.com/getsentry/sentry-javascript/pull/27475) |

[`sentry-manual.yaml`](sentry-manual.yaml) also records these workarounds, which make the checks pass. [How tracing works](#how-tracing-works) explains each one.

| Ledger entry | Check it keeps passing | Draft |
| --- | --- | --- |
| `conversation-id-hook` | `conversation-is-ticket` | [`pi-durable-conversation-id.md`](../../../docs/system/drafts/pi-durable-conversation-id.md) |
| `trace-propagation-bindings` | `turn-is-one-trace` | [`cloudflare-vite-plugin-without-wrangler.md`](../../../docs/system/drafts/cloudflare-vite-plugin-without-wrangler.md) |
| `webhook-ignores-unsampled-parent` | `turn-is-one-trace` | [`sentry-webhooks-propagate-unsampled-trace.md`](../../../docs/system/drafts/sentry-webhooks-propagate-unsampled-trace.md) |
| `agent-name-per-role` | `agents-named`, `agent-name-on-children` | [`pi-durable-agent-name.md`](../../../docs/system/drafts/pi-durable-agent-name.md) |

The remaining entries are app choices, extra telemetry the factory wants for itself:

- `ticket-attributes` puts `factory.*` attributes on ticket spans and agent roots.
- `transition-logs` writes one log line and one `factory.ticket_transition` count per ticket transition, plus one log per dropped webhook or command result.
- `needs-you-error` captures a `FactoryNeedsYouError`, fingerprinted by reason, when a command needs a person.
- `capacity-rollover-monitor` wraps Capacity's daily UTC rollover in a cron check-in.
- `factory-sign-in` signs the operator in with Sentry and links a ticket to its issue and Conversation.
- `monitor-evidence` plans project monitors and reads alert evidence from Explore.
- `operator-evidence` reads source links, release checks, conversations and model costs by agent.

## Gotchas

- **Docker must run before the scenarios.** The first run builds the amd64 sandbox image, which takes a while. Set `FACTORY_SANDBOX_IMAGE` to reuse a build.
- **Self-contained lockfile.** Always install and run commands inside `examples/coding-factory/js-pi-durable/`, not at the repository root.
- **Incomplete setup drops webhooks.** A delivery received before `ready` is acknowledged and dropped. Assign the issue again after setup.
- **Alerts fire late.** The hand-off alert's "seen 3 times within an hour" filter is checked when an event arrives. So it fires on the third event of a new issue, not the first.
- **No content-capture environment variables.** Following [`docs/system/baseline.md`](../../../docs/system/baseline.md) and [section 7.3 of the PRD](PRD.md#73-the-factorys-own-telemetry), prompt and completion capture uses the SDK default and reads no environment variable.
- **Sentry's Vite plugin needs `wrangler`.** `@sentry/cloudflare/vite` imports it even though nothing here runs Wrangler, so it stays a dev dependency.
- **Preview cleanup.** If Sentry denies a deletion, destroy fails. It tries to turn off deliveries to the retired Worker. Restore the deployer's permissions and repeat the same destroy command. The shared preview token stays in place.
- **Alchemy state lives in R2 through a small backend.** Alchemy's own Cloudflare state store needs a Secrets Store role nobody on the team has. So [infra/r2-state.ts](infra/r2-state.ts) keeps state in the R2 bucket `coding-factory-alchemy-state` over the REST API, encrypted with `ALCHEMY_STATE_PASSPHRASE`. R2's REST API ignores conditional headers, so two deploys of one stage at once could overwrite each other. Deploy each stage from one place at a time. The deploy workflow planned in PRD section 14 will hold one deploy per stage with a concurrency group.

## Last live run

Live runs are maintainer-only. They spend real model budget and write to real services. You do not need one to use or adapt the example. The checker's `live` mode sends model requests and telemetry to the real services and keeps issue and repository writes local. The runs below used the deployed factory and fixture. This record does not list a commit, SDK version or total cost for them.

**December 16, 2026.** Three isolated fixture runs reached their test budgets after they submitted a change. Their transition logs went to production Sentry with the environment `factory-live-test`. The [monitor issue](https://sentry-developer-experience.sentry.io/issues/7902127100/) opened automatically, and the triager reported the submissions. The original logs omitted the budget stop. A second set of three [labeled replays](https://sentry-developer-experience.sentry.io/explore/traces/trace/f00e591f57ae43bc996ba3263429a603/) reopened the issue. The [regression](https://sentry-developer-experience.sentry.io/explore/traces/trace/59965d168e3242baa310923b286ba5fc/) arrived while the Factory still showed the first report and Sentry still served the old reading.

After the fix was deployed, the [regression webhook was replayed](https://sentry-developer-experience.sentry.io/explore/traces/trace/a4aed8a7644b40e9b5f25e7e76d7f9da/) with a new delivery ID. The [second review](https://sentry-developer-experience.sentry.io/explore/traces/trace/cf8f5c685db04447a43798db1feb01a7/) used the new hour of evidence and reported that all three fixers had submitted changes before their budgets ran out. It left the budget unchanged and opened no draft.

<details>
<summary>Earlier runs, December 14 and 15, 2026</summary>

**December 15, 2026 (Toronto).** The [last page failed](https://sentry-developer-experience.sentry.io/explore/traces/trace/034e88bc73ea43338383c63c2094443a/) on the deployed fixture. A manual assignment of [the issue](https://sentry-developer-experience.sentry.io/issues/7902018823/) started the Factory. After a review round, [the draft](https://github.com/getsentry/coding-factory-fixture/pull/7) merged. Sentry resolved the issue before the new container was serving. On [the deployed commit](https://github.com/getsentry/coding-factory-fixture/commit/01093b32e046f0f4725372aef757f888e9bcc670), the production query found two correct [first pages](https://sentry-developer-experience.sentry.io/explore/traces/trace/8ad47d3f146648b49189f4b8c10331c8/), three correct [last pages](https://sentry-developer-experience.sentry.io/explore/traces/trace/e5ac91f16198448e95a66bd09d3b9b80/) and no failed page spans. Three requests during container startup failed before they reached the app. They are outside the page check.

The same run exposed [a premature submission](https://sentry-developer-experience.sentry.io/explore/traces/trace/8b3a962faf484b4da759f3a1a58b0916/). The fixer recovered on its own, but the rejected submission created an exception. A supervised run with real models, a redacted event and an isolated checkout proposed returning a tool error. The [replay](emulate.yaml) checks the failed submission and its successful retry. This run used local Sentry and GitHub emulators.

**December 14, 2026.** The deployed fixture produced [a paused fix](https://github.com/getsentry/coding-factory-fixture/pull/4) and [an automatic hand-off](https://github.com/getsentry/coding-factory-fixture/pull/5). The first resumed at review with the same commit. The second [issue](https://sentry-developer-experience.sentry.io/issues/7900173945/) resolved when Sentry received the release that contained the merge, then regressed on the next release. On the second attempt, the triager stopped without submitting a decision. Both tickets were ignored after the test. The [fixture reset](https://github.com/getsentry/coding-factory-fixture/commit/614d843ddd3304f9d06430d8350d20db2172f03b) preserves CI.

</details>

### Repeat the deployed test

1. Get permission for model spend and external writes. Then follow [tests 1 and 3](PRD.md#16-tests). Give each run a fresh `RUN_ID`.
2. After the merge, register a release for just the fixture project, with the repository and merge SHA. Wait for resolution. A merge alone can leave Sentry waiting for a release.
3. Restore the planted bug, register the new commit as a later release, and send the same fingerprint with that release in the event.
4. After indexing, run `node scenarios/check-stuck.ts <ticket-key>` from this folder with the Sentry CLI signed in. It checks the [configured log query](factory.config.ts) against the last day of Factory transitions. Automatic hand-off from this monitor is not enabled.

## Run it for real

Running the factory for real means deploying a stage to Cloudflare with Alchemy, connecting it to a Sentry organization and a GitHub App, and paying for model calls. [`OPERATING.md`](OPERATING.md) has the full operator guide. Start with [Set up a preview](OPERATING.md#set-up-a-preview), then [Watch and act](OPERATING.md#watch-and-act).

The guide covers these tasks:

- <a id="set-up-a-preview"></a>[Set up a preview](OPERATING.md#set-up-a-preview) covers credentials, the OAuth application, `pnpm stage:deploy`, the setup wizard and removing a preview.
- <a id="watch-and-act"></a>[Watch and act](OPERATING.md#watch-and-act) covers the board, **Resume** and **Ignore**, run records and the ticket journal.
- <a id="choose-the-model-accounts"></a>[Choose the model accounts](OPERATING.md#choose-the-model-accounts) compares OpenRouter with direct Anthropic and OpenAI keys, and warns about spending subscription credits.
- <a id="hand-off-a-span-log-or-metric-monitor"></a>[Hand off a span, log or metric monitor](OPERATING.md#hand-off-a-span-log-or-metric-monitor) sends monitor issues to the factory.
- <a id="find-the-source-file"></a>[Find the source file](OPERATING.md#find-the-source-file) covers code mappings and the source-file warning.
- <a id="manage-production-monitors"></a>[Manage production monitors](OPERATING.md#manage-production-monitors) plans and deploys monitors with `pnpm sentry:plan` and `pnpm sentry:deploy`.
- <a id="ask-the-factory-to-investigate-stopped-work"></a>[Ask the Factory to investigate stopped work](OPERATING.md#ask-the-factory-to-investigate-stopped-work) sets up the Factory review loop for stuck tickets.
- <a id="verify-a-production-fix"></a>[Verify a production fix](OPERATING.md#verify-a-production-fix) sets up release checks after a merge.
- <a id="improve-an-agent"></a>[Improve an agent](OPERATING.md#improve-an-agent) explains the **Agent runs** report and the [operator guide](../../../.factory/README.md).
- <a id="extend-a-loop"></a>[Extend a loop](OPERATING.md#extend-a-loop) adds tools, checks and notifications.
- <a id="connect-another-system"></a>[Connect another system](OPERATING.md#connect-another-system) adds a Linear source or a custom forge, runner or agent runtime.
