# Coding factory on Cloudflare Durable Objects with pi-durable

[All examples](../../../README.md#choose-an-example) · [How tracing works](#how-tracing-works) · [Run it](#driving-it)

## What it is

A Sentry issue arrives by webhook. One agent decides whether to investigate, another writes and tests a fix, and a third reviews it. If the review passes, the factory opens a draft pull request. Each agent runs in a Cloudflare Durable Object. A single issue can span hours and survive restarts. The issue ID groups the work into one conversation in Sentry.

**See it first.** Choose **Take the guided tour** on the sign-in screen, **Tour** on the board, or open `/?demo` on your deployment. The [guide](docs/tour.png) runs on top of the same board and ticket details you use in production. **Show me around** goes step by step and **Watch tour** plays by itself. Close it at any point to explore, then choose **Resume tour** to continue. Nine fictional tickets surround one recorded [fix from a test app](https://github.com/getsentry/coding-factory-fixture/pull/10). The demo needs no account, never loads your tickets and can't start a run. Its links into Sentry require access to the example organization.

To see what a reviewer sees, open `/?demo&ticket=CHECKOUT-82` and choose **Review changes**. It shows a sample patch and its regression test.

[Run locally](#driving-it) with Node.js 24, pnpm, Docker and `pgrep`. The first run builds a Linux amd64 image. The scenarios use simulated services and need no credentials.

- [Check the code without Docker](#check-the-code-without-docker) or [start with a copy that has no tracing](#run-the-factory-without-tracing).
- [Adapt the Cloudflare tracing setup](#how-tracing-works) for your own Worker.
- [Run your own factory](SELF_HOSTING.md) with one application, one repository and manual assignment.
- [Operate the factory](#run-it-for-real), or [edit its workflow](OPERATING.md#define-the-factory) and compare a proposal on past incidents.

### Where the code is

| File | What it does |
| --- | --- |
| [`src/worker.ts`](src/worker.ts) | The Worker entry. It routes webhooks and the UI, and wraps every Durable Object class with Sentry. |
| [`src/runtime/ticket-object.ts`](src/runtime/ticket-object.ts) | The Ticket Durable Object, which saves each ticket's state and records its transitions |
| [`src/machines/ticket-machine.ts`](src/machines/ticket-machine.ts) | The ticket state machine |
| [`src/runtime/agent-object.ts`](src/runtime/agent-object.ts) | The base for the three agent Durable Objects that run pi-durable |
| [`factory/`](factory/factory.yaml) | The workflow, and each agent's instructions, model and tools |
| [`src/agents/models.ts`](src/agents/models.ts) | The supported models and their prices |
| [`src/runtime/sentry-source.ts`](src/runtime/sentry-source.ts) | The Sentry webhook source, which checks and decodes deliveries |
| [`factory.config.ts`](factory.config.ts) | The maintainers' deployment. Copy the [starter](factory.starter.ts) for your own. |
| [`reference.ts`](reference.ts) | The loops that the checker's scenarios exercise |
| [`src/sentry/`](src/sentry/) | All of the Sentry setup, described in [How tracing works](#how-tracing-works) |
| [`vite.config.ts`](vite.config.ts) | The build, with Sentry's Cloudflare Vite plugin |
| [`container/Dockerfile`](container/Dockerfile) | The sandbox image the agents run git, pi-env and Node tests in |
| [`alchemy.run.ts`](alchemy.run.ts) and [`sentry.run.ts`](sentry.run.ts) | The deployment stack and the production monitor stack |

These files exist only to check the example, and you can skip them when you adapt it: [`scenarios/`](scenarios/), [`emulate.yaml`](emulate.yaml), [`eval/`](eval/), [`scripts/strip-sentry.ts`](scripts/strip-sentry.ts), [`scripts/uninstrumented.ts`](scripts/uninstrumented.ts) and [`example.yaml`](example.yaml).

### How tracing works

Once the Worker and its Durable Objects are wrapped, Sentry's Cloudflare SDK records these with no further code:

- a span for each Worker request and each Durable Object request, RPC call and alarm
- through its pi-durable integration, an `invoke_agent` span for each agent run, a `chat` span for each model call and an `execute_tool` span for each tool call
- logs, which v11 sends by default

To trace your own Worker, start with these three changes.

1. Add `@sentry/cloudflare` to your dependencies and `sentryCloudflareVitePlugin()` to your Vite config, as [`vite.config.ts`](vite.config.ts) does.
2. Read the project DSN from `SENTRY_DSN`. The [demo configuration](src/sentry/baseline.ts) samples every trace. Choose a rate that fits your traffic.
3. Wrap the Worker's default export with `Sentry.withSentry`, and each Durable Object class with `Sentry.instrumentDurableObjectWithSentry`. [`src/sentry/worker.ts`](src/sentry/worker.ts) defines both wrappers, and [`src/worker.ts`](src/worker.ts) applies them.

The factory adds four things beyond that base.

- **Traces carry across objects.** `rpcTracePropagationBindings` in [`src/sentry/worker.ts`](src/sentry/worker.ts) lists the seven Durable Object bindings, so a call from one object to another continues the caller's trace. The Vite plugin finds them by itself only from a wrangler config, and this project has none.
- **Webhooks always sampled.** The `tracesSampler` in the same file samples `/api/webhooks/sentry`, even when the incoming webhook's trace header says to skip sampling.
- **Each agent named.** An integration in the same file names each agent span and its children after its role, `triager`, `fixer` or `reviewer`, also after a restart.
- **One Conversation per ticket.** A [conversation hook](src/sentry/conversation-id.ts), passed as `conversationCreated` in [`src/runtime/agent-object.ts`](src/runtime/agent-object.ts), stores the ticket key as pi-durable's provider session id. Sentry then sets it as `gen_ai.conversation.id`, which groups every attempt and restart.

The factory also [records ticket transitions](src/sentry/telemetry.ts) as logs and metrics, and adds its own ticket attributes. You can trace the agent runs without copying these extra fields.

**Prompts and replies are recorded.** The factory keeps the SDK's default for content and reads no environment variable for it. So the agent spans can hold the issue details, stack traces and source code that the agents read or write. The board itself omits prompts, input hashes, raw logs and hints.

## Scenarios

The [checker](../../../docs/system/checker.md) runs [these scenarios](example.yaml) against local stand-ins. The Worker receives signed webhook requests in workerd. The agents run git, pi-env and Node tests in an isolated Docker container against a [small copy](scenarios/fixture/src/books.ts) of the [fixture](https://github.com/getsentry/coding-factory-fixture/blob/49def366e2a2b4b746dcfe3f31b36429e7340134/src/books.ts). GitHub and the Sentry issue API are local emulators. Sentry Local captures the SDK envelopes.

Run any scenario alone from the repository root after the [install step](#driving-it):

| Scenario | What it plays | Command |
| --- | --- | --- |
| `ticket` (2 turns) | An alert opens a ticket. The factory fixes it, reviews it and opens a draft PR, which merges in the emulator. A release check replays [recorded page counts](src/adapters/fixtures/pages.json) for the merge. A regression then starts a second attempt, which must link to the new trace even though Sentry first returns the old event. | `pnpm --dir tools/checker check coding-factory/js-pi-durable --scenario ticket` |
| `ticket-restart` (1 turn, emulated only) | Kills workerd and stops the sandbox in the middle of the `fixer`, restarts, and completes without repeating finished pushes, notes or PRs. The fixer reads a feature flag through pi, and both fixes run the scan before push. | `pnpm --dir tools/checker check coding-factory/js-pi-durable --scenario ticket-restart` |
| `stuck` (2 turns) | Hits the per-attempt budget cap and saves state in `stuck` with a note and a pushed branch. On reassignment it resumes in the same conversation. | `pnpm --dir tools/checker check coding-factory/js-pi-durable --scenario stuck` |
| `decline` (1 turn) | The `triager` declines an unactionable issue and posts the reason, without error status. | `pnpm --dir tools/checker check coding-factory/js-pi-durable --scenario decline` |
| `tool-failure` (1 turn) | A temporary Git hook in the sandbox rejects the first commit. The scripted fixer tries to submit before it commits, retries the commit and submits again. Both submissions appear in the trace. Only the second succeeds, and the first creates no Factory issue. | `pnpm --dir tools/checker check coding-factory/js-pi-durable --scenario tool-failure` |

The checker runs `pnpm scenario <name>` from this folder. That command works only under the checker, which supplies the local endpoints.

## Entry points

- **`POST /api/webhooks/<source>`** ([src/worker.ts](src/worker.ts)). Each ticket source's webhooks go to that source ([src/seams/ticket-source.ts](src/seams/ticket-source.ts)), which checks and decodes them and hands them to the ticket. Sentry is the only source so far, at `/api/webhooks/sentry` ([src/runtime/sentry-source.ts](src/runtime/sentry-source.ts)). It checks `Sentry-Hook-Signature` on at most 256 KB of body, uses the `request-id` header as the delivery id, and decodes the delivery ([src/adapters/sentry-webhooks.ts](src/adapters/sentry-webhooks.ts)).
  - Issue created, assigned to the stage's team, resolved, ignored and reopened go straight to the issue's Ticket object.
  - A hand-off alert (`event_alert`) or a comment names the issue only by number. So it goes to that issue's Issue Inbox object, which looks up the short ID, the ticket key, and passes it on.
  - Issues from projects the stage doesn't watch are dropped.
  - Past the source, nothing knows where a ticket came from. Claiming, notes and status reads go back through the ticket's source, found from its key.
- **`GET /api/health`** returns only the stage name and setup state. The stage needs both providers to be ready for intake.
- **`GET /`** opens the [Effect UI](src/ui/main.ts). [The Worker](src/runtime/factory-ui.ts) serves the dashboard and accepts operator actions under `/api/factory`. Anonymous visitors can see whether sign-in is configured.

Run `pnpm stage:check --stage prod` or `pnpm stage:check --stage pr-123` for the exact URL. [The maintainers’ deployment](https://factory.sentry.new/) requires operator sign-in.

## Driving it

Start Docker and run these commands from the repository root. Use Node.js 24 or later, pnpm and `pgrep`. The five scenarios use local services and scripted model replies. No keys are needed.

```sh
pnpm --dir tools/checker install --frozen-lockfile
pnpm --dir examples/coding-factory/js-pi-durable install --frozen-lockfile
pnpm --dir tools/checker check coding-factory/js-pi-durable
```

Look for `PASS (5 scenarios)`. The first run builds a [Linux amd64 image](container/Dockerfile) and needs network access to download its dependencies. If Docker Hub is unavailable and you already built this image, set `FACTORY_SANDBOX_IMAGE` to its local image ID before running the check. Use `docker image ls` to find the ID.

To run one scenario, add `--scenario <name>`, as the [Scenarios](#scenarios) table shows. For a result you did not expect, start with [doctor](../../../tools/checker/README.md#reading-a-run).

The `ticket` scenario also writes `runs/examples/coding-factory/js-pi-durable/ticket/loop.json`. The [scenario](scenarios/run.ts) records each role, model, version, outcome and elapsed time there, with the regression test and the replayed release result. Scripted calls have no bill, so the cost is null. Match each run ID to `factory.run_id` in the trace capture next to it.

### What the trace holds

Each run writes `runs/examples/coding-factory/js-pi-durable/<scenario>/capture.ndjson`. In every scenario, look for these:

- Each turn has one webhook trace, whose root is the webhook request, and one or more agent-run traces. Each agent run sits under the Durable Object alarm that submitted it and carries the same `factory.delivery_id` as the webhook. The checker joins them into one turn by that ID.
- `invoke_agent` spans and their children carry `gen_ai.agent.name` set to `triager`, `fixer` or `reviewer`.
- Every AI span carries `gen_ai.conversation.id` set to the ticket key, `CODING-FACTORY-FIXTURE-PROD-1`, across attempts and restarts.
- Ticket spans carry `factory.ticket_key`, `factory.attempt` and `factory.ticket_state` to identify the ticket, attempt and current state.

Each scenario also ends in its own state:

- `ticket` opens and merges a draft PR in the GitHub emulator, then handles the regression on a second attempt in the same Conversation.
- `ticket-restart` finishes after the crash without a second push, note or PR.
- `stuck` writes a transition log with `factory.ticket_state: stuck`, `factory.reason: run_fixer: change_submitted` and `factory.stop_reason: budget_spent`. The pause is not an error. The second turn resumes in the same Conversation.
- `decline` posts the triager's reason, without error status.
- `tool-failure` has two `execute_tool` spans for `submit_fix`, one with status `error` and one with status `ok`. The capture holds no Factory exception event.

In Sentry, open **Insights** > **AI Agents** for agent runs, and search **Explore** > **Conversations** for the ticket key.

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

`pnpm lint` checks formatting and runs [type-aware Oxlint](oxlint.config.ts) with [RatStack's Ultracite core and native rule settings](https://github.com/joelhooks/rat-stack/blob/main/oxlint.config.ts). Eight [rules adapted from Dillon Mulroy's anti-slop](https://github.com/nkzw-tech/oxlint-config/blob/main/quality/index.js) also catch chained casts, reflective access, lost type information and repeated array or object copies.

Nine [RatStack Effect rules](tools/oxlint/anti-slop/UPSTREAM.md) check tagged data and errors, matching, error causes, service imports and operation spans. Use schema constructors and guards for tagged data. When an Effect operation turns a failure into a domain error, keep its original cause. The service import rule checks relative paths.

CI runs the same `pnpm lint` command. Every warning or error fails the check. Use `pnpm lint:strict` to run Oxlint alone.

</details>

### Run the factory without tracing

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

## Setup notes

- **Docker must run before the scenarios.** The first run builds the amd64 sandbox image, which takes a while. Set `FACTORY_SANDBOX_IMAGE` to reuse a build.
- **Self-contained lockfile.** Always install and run commands inside `examples/coding-factory/js-pi-durable/`, not at the repository root.
- **Incomplete setup drops webhooks.** A delivery received before `ready` is acknowledged and dropped. Assign the issue again after setup.
- **Alerts fire late.** The hand-off alert's "seen 3 times within an hour" filter is checked when an event arrives. So it fires on the third event of a new issue, not the first.
- **No content-capture environment variables.** Following [`docs/system/baseline.md`](../../../docs/system/baseline.md) and [section 7.3 of the PRD](PRD.md#73-the-factorys-own-telemetry), prompt and completion capture uses the SDK default and reads no environment variable.
- **Preview cleanup.** If Sentry denies deletion, destroy fails. It tries to turn off deliveries to the retired Worker. Restore the deployer's permissions and repeat the same destroy command.
- **Alchemy state lives in R2 through a small backend.** [The state store](infra/r2-state.ts) uses the configured R2 bucket and encrypts everything it stores with `ALCHEMY_STATE_PASSPHRASE`. A file saved before December 23, 2026 can hold readable Worker secrets until a deploy changes the Worker. R2's REST API ignores conditional headers, so two deploys of one stage at once could overwrite each other. Deploy each stage from one place at a time. The [deploy workflow](OPERATING.md#deploy-production) runs one production deploy at a time.

## Run it for real

Running the factory for real means deploying a stage to Cloudflare with Alchemy, connecting it to a Sentry organization and a GitHub App, and paying for model calls. [`OPERATING.md`](OPERATING.md) has the full operator guide. Start with [Set up a preview](OPERATING.md#set-up-a-preview), then [Watch and act](OPERATING.md#watch-and-act).

The guide covers these tasks:

- <a id="deploy-production"></a>[Deploy production](OPERATING.md#deploy-production) covers what happens after a merge, what still needs a person and how to undo a deploy.
- <a id="set-up-a-preview"></a>[Set up a preview](OPERATING.md#set-up-a-preview) covers credentials, the OAuth application, `pnpm stage:deploy`, the setup wizard and removing a preview.
- <a id="watch-and-act"></a>[Watch and act](OPERATING.md#watch-and-act) covers the board, **Resume** and **Ignore**, run records and the ticket journal.
- <a id="define-the-factory"></a>[Define the Factory](OPERATING.md#define-the-factory) edits, exports and benchmarks the workflow, workers and routes.
- <a id="choose-the-model-accounts"></a>[Choose the model accounts](OPERATING.md#choose-the-model-accounts) compares OpenRouter with direct Anthropic and OpenAI keys, and warns about spending subscription credits.
- <a id="hand-off-a-span-log-or-metric-monitor"></a>[Hand off a span, log or metric monitor](OPERATING.md#hand-off-a-span-log-or-metric-monitor) sends monitor issues to the factory.
- <a id="find-the-source-file"></a>[Find the source file](OPERATING.md#find-the-source-file) covers code mappings and the source-file warning.
- <a id="manage-production-monitors"></a>[Manage production monitors](OPERATING.md#manage-production-monitors) plans and deploys monitors with `pnpm sentry:plan` and `pnpm sentry:deploy`.
- <a id="ask-the-factory-to-investigate-stopped-work"></a>[Ask the Factory to investigate stopped work](OPERATING.md#ask-the-factory-to-investigate-stopped-work) sets up the Factory review loop for stuck tickets and single agent runs.
- <a id="verify-a-production-fix"></a>[Verify a production fix](OPERATING.md#verify-a-production-fix) sets up release checks after a merge.
- <a id="improve-an-agent"></a>[Improve an agent](OPERATING.md#improve-an-agent) explains the **Agent runs** report and the [operator guide](../../../.factory/README.md).
- <a id="extend-a-loop"></a>[Extend a loop](OPERATING.md#extend-a-loop) adds tools, checks and notifications.
- <a id="connect-another-system"></a>[Connect another system](OPERATING.md#connect-another-system) adds a Linear source or a custom forge, runner or agent runtime.
