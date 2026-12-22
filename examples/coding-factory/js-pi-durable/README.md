# Coding Factory (`js-pi-durable`)

## What it is

An alert or assignment in Sentry starts one ticket. The triager checks the evidence. If the issue needs a fix, the fixer writes code and a regression test. A separate reviewer checks the change before the Factory opens a draft PR. Your team decides what to merge and deploy.

Choose **Take the guided tour** when signed out, **Tour** on the board, or open `/?demo`. The [guide](docs/tour.png) overlays the same board and ticket details you use in production. Filter four projects, search tickets or open a card. Close the guide at any point to keep exploring. **Resume tour** returns to your place.

Choose **Show me around** to step through the tour or **Watch tour** for automatic playback. Nine fictional tickets surround one recorded [fix from a test app](https://github.com/getsentry/coding-factory-fixture/pull/10). Follow it from a Sentry issue to a draft, human review and a release check. Then inspect how the agents worked. The demo uses local data, needs no login and cannot start work or change live tickets. Links into Sentry require access to the example organization.

For a quick review demo, open `/?demo&ticket=CHECKOUT-82` or choose **Review PR #182** under **Needs you**. Select **Review changes** to inspect the sample patch and its regression test without a GitHub account.

Open a live ticket to answer two questions.

- **Did the change work?** When the event has a trace, **Issue trace** opens the request the agents investigated. After merge, a configured [production check](#verify-a-production-fix) looks for evidence from the new release. For example, the book service must return the right books on the first and last pages. A later failure brings the ticket back to **Needs you**.
- **How did the agents do?** **Agent runs** shows each recent decision in this attempt, how long it took and what it cost. **Agent traces** opens the ticket’s Sentry conversation across attempts. Inspect the model and tool calls there, then [replay a failure](#improve-an-agent) before changing a worker.

The Worker and board use TypeScript, Effect and Effect UI. The three [workers](factory/workers) run on pi-durable in Cloudflare Durable Objects instrumented with `@sentry/cloudflare`.

**[Run your own factory](SELF_HOSTING.md)** with one application, one repository and manual assignment. Start with the [starter](factory.starter.ts). The checked-in [deployment](factory.config.ts) is for the project maintainers. The [reference loops](reference.ts) also power the checker, so you can change your deployment without changing what the scenarios exercise.

[Edit the workflow](#define-the-factory) to change what the agents do, compare a proposal on past incidents and export it for another installation.

### How tracing works

- **Automatic** — Sentry’s Cloudflare SDK traces Worker requests and Durable Object calls. Its pi-durable integration traces agent runs, model calls and tools.
- **App code** — The [Worker setup](src/sentry/worker.ts) connects calls across objects and names each role. A [conversation hook](src/sentry/conversation-id.ts) uses the ticket key to group retries and restarts. The factory [records ticket transitions](src/sentry/telemetry.ts) as logs and metrics.
- **Delivery** — The factory’s `tracesSampler` keeps traces for `/api/webhooks/sentry` even when the incoming webhook’s trace header says to skip sampling. The Cloudflare SDK sends the factory’s traces to the project selected by [`SENTRY_DSN`](src/sentry/baseline.ts).

## Scenarios

Run from the repository root with Node 24 or newer, pnpm, Docker and `pgrep`. The sandbox runs Linux on amd64. The first run builds [the sandbox image](container/Dockerfile). Set `FACTORY_SANDBOX_IMAGE` to reuse a local build.

```bash
pnpm --dir tools/checker check examples/coding-factory/js-pi-durable
```

The [checker](../../../docs/system/checker.md) supplies the local endpoints and runs [these scenarios](example.yaml). Add `--scenario ticket` for just the first. The Worker receives signed webhook requests in workerd. The agents run git, pi-env and Node tests in an isolated container against a [small copy](scenarios/fixture/src/books.ts) of the [fixture](https://github.com/getsentry/coding-factory-fixture/blob/49def366e2a2b4b746dcfe3f31b36429e7340134/src/books.ts). GitHub and the Sentry issue API are local. Sentry Local captures SDK envelopes in emulated mode. The checker's `live` command sends model requests and telemetry to the real services and keeps issue and repository writes local.

- **`ticket`** (`pnpm scenario ticket`, 2 turns) follows one alert through a tested fix, review, a simulated merge, a release check and a new attempt after a regression. The regression arrives before the new event is indexed. The scenario checks that the second attempt links to the new trace even though Sentry returns the old event once. It replays [recorded page counts](src/adapters/fixtures/pages.json) for the merge SHA. No service is deployed.
- **`ticket-restart`** (`pnpm scenario ticket-restart`, 1 turn, `modes: [emulated]`): Kills workerd and stops the sandbox mid-`fixer`, restarts, and completes without repeating finished pushes, notes, or PRs. The fixer reads a feature flag through pi and both fixes run the scan before push.
- **`stuck`** (`pnpm scenario stuck`, 2 turns): Hits the per-attempt budget cap, saves state in `stuck` with a note and pushed branch, and resumes in the same conversation on reassignment.
- **`decline`** (`pnpm scenario decline`, 1 turn): `triager` declines an unactionable issue and posts the reason without error status.
- **`tool-failure`** (`pnpm scenario tool-failure`, 1 turn) rejects the first commit with a temporary Git hook in the isolated sandbox. The scripted fixer tries to submit before committing, retries the commit and submits again. Both submissions appear in the trace. Only the second succeeds, and the first creates no Factory issue.

For one complete local run, use the following commands from the repository root.

```sh
cell=examples/coding-factory/js-pi-durable
pnpm --dir tools/checker check "$cell" --mode emulated --scenario ticket &&
  cat "runs/$cell/ticket/loop.json"
```

The [scenario](scenarios/run.ts) records each role, model, version, outcome and elapsed time alongside the regression test and replayed release result. Scripted calls have no bill, so cost is null. Match each run ID to `factory.run_id` in the adjacent trace capture. This checks the whole workflow with fixed replies. The [triage benchmark](#define-the-factory) separately compares decisions on the same incidents.

## Run the factory without tracing

Use this copy to evaluate whether an agent can add Sentry tracing to a working factory. The factory still takes Sentry issues as input. The [generator](scripts/strip-sentry.ts) leaves out the SDK, Vite plugin, telemetry destination and deployment files. It connects the existing observation hooks to [functions that emit nothing](scripts/uninstrumented.ts).

From the repository root, with the same prerequisites as the scenarios, run the [fixture test](eval/fixture.test.ts).

```bash
cell=examples/coding-factory/js-pi-durable
pnpm --dir tools/checker install --frozen-lockfile
pnpm --dir "$cell" install --frozen-lockfile
pnpm --dir "$cell" test:fixture
```

The test installs a fresh copy in a temporary directory, checks for any installed `@sentry/*` packages and type-checks the app. Local emulators supply a signed hand-off, GitHub and scripted model replies. The Worker runs all three agents. In Docker, [the sandbox](scenarios/docker.ts) runs the proposed test on the fix, then restores the original pagination code and requires the test to fail. The scenario also exercises a simulated merge, resolution and regression. No credentials or deployed stage are needed.

To keep a copy for evaluation, choose a new directory and run the generator yourself. It reads tracked files from the current checkout. Commit or stage new source files before generating.

```bash
cell=examples/coding-factory/js-pi-durable
out="$(mktemp -d)/factory"
pnpm --dir "$cell" fixture "$out"
pnpm --dir "$out" install --frozen-lockfile
pnpm --dir "$out" test
```

The copy's tests exercise the application. The full ticket scenario uses the emulators hosted by the parent repository's fixture test.

## Entry points

- **`POST /api/webhooks/<source>`** ([src/worker.ts](src/worker.ts)): each ticket source's webhooks go to that source ([src/seams/ticket-source.ts](src/seams/ticket-source.ts)), which checks, decodes and hands them to the ticket. Sentry is the only source so far, at `/api/webhooks/sentry` ([src/runtime/sentry-source.ts](src/runtime/sentry-source.ts)). It checks `Sentry-Hook-Signature` on at most 256 KB of body, uses the `request-id` header as the delivery id, and decodes the delivery ([src/adapters/sentry-webhooks.ts](src/adapters/sentry-webhooks.ts)). Issue created, assigned (to the stage's team), resolved, ignored and reopened go straight to the issue's Ticket object. A hand-off alert (`event_alert`) or a comment names the issue only by number, so it goes to that issue's Issue Inbox object, which looks up the short ID (the ticket key) and passes it on. Issues from projects the stage doesn't watch are dropped. Past the source, nothing knows where a ticket came from: claiming, notes and status reads go back through the ticket's source, found from its key.
- **`GET /api/health`** returns only the stage name and setup state. The stage needs both providers to be ready for intake.
- **`GET /`** opens the [Effect UI](src/ui/main.ts). [The Worker](src/runtime/factory-ui.ts) serves the dashboard and accepts operator actions under `/api/factory`. Anonymous visitors can see whether sign-in is configured.

- **Host** — Run `pnpm stage:check --stage prod` or `pnpm stage:check --stage pr-123` for the exact URL. [The maintainers’ deployment](https://factory.sentry.new/) requires operator sign-in.

## Driving it

From this directory, check the Worker, browser build and state machines locally.

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm build
pnpm lint
pnpm test
pnpm exec vite build
```

The [Worker test](src/runtime/factory-ui.test.ts) exercises sign-in, setup and a signed issue delivery through to Resume and Ignore in workerd. External provider responses are local fixtures. No account or live agent is needed.

### Lint and format

Run `pnpm format` to apply [RatStack’s Oxfmt preset](https://github.com/joelhooks/rat-stack/blob/main/oxfmt.config.ts). The [formatter](oxfmt.config.ts) leaves recorded responses and the scenario checkout alone so the planted bug stays at the lines in its stack trace.

`pnpm lint` checks formatting and runs [type-aware Oxlint](oxlint.config.ts) with [RatStack’s Ultracite core and native rule settings](https://github.com/joelhooks/rat-stack/blob/main/oxlint.config.ts). Eight [rules adapted from Dillon Mulroy’s anti-slop](https://github.com/nkzw-tech/oxlint-config/blob/main/quality/index.js) also catch chained casts, reflective access, lost type information and repeated array or object copies. The factory keeps its Sentry ledger comments.

Nine [RatStack Effect rules](tools/oxlint/anti-slop/UPSTREAM.md) check tagged data and errors, matching, error causes, service imports and operation spans. Use schema constructors and guards for tagged data. When an Effect operation turns a failure into a domain error, keep its original cause. The service import rule checks relative paths.

CI runs the same `pnpm lint` command. Every warning or error fails the check. Use `pnpm lint:strict` to run Oxlint alone.

### Hand off a span, log or metric monitor

In [the factory settings](factory.config.ts), put the exact names of existing Sentry monitors in the project’s `takeIssuesFrom` list. Alchemy looks them up during planning and fails if a name is missing or ambiguous. Only the hand-off alert changes. Omitting `takeIssuesFrom` selects Issue Stream with three events in an hour. The starter sets an explicit empty list to accept new issues by assignment only.

For a monitor that produces one event when it crosses its threshold, use `only: { seenAtLeast: 1, within: "1 hour" }`. This applies to **every** monitor in that loop. To keep a different threshold for errors, leave the loop’s filter alone and point a separate Sentry alert on that project at the same integration.

The [inbox](src/runtime/issue-inbox-object.ts) maps a signed `metric_alert` to its issue through Sentry’s [incident lookup](https://github.com/getsentry/sentry/blob/master/src/sentry/workflow_engine/endpoints/organization_incident_groupopenperiod_index.py). It checks the issue is still unresolved and belongs to the named project. A normal issue assignment or `event_alert` can also bring in a monitor issue. A monitor recovery alert alone leaves the ticket running. Resolving the Sentry issue stops work and closes an unmerged draft, including an instrumentation draft.

The [evidence reader](src/adapters/sentry-evidence.ts) uses the monitor snapshot on the latest event. It asks [Sentry Explore](https://docs.sentry.io/api/explore/query-explore-events-in-timeseries-format/) for the six complete intervals before detection, scoped to that project, filter and environment. Transient errors retry. If the integration lacks access, the trend is recorded as missing. A measured zero stays zero. The board shows the trigger, reading and missing signals. Open **Issue** to inspect the evidence in Sentry. [See a sample monitor ticket](docs/monitor-ticket.png).

- **Report** posts findings to the issue in production without starting a sandbox.
- **Instrument** asks the fixer and reviewer to add and test the missing trace or log while leaving application behavior alone. The draft omits the automatic resolution instruction so the issue stays open after merge.
- **Fix** still requires evidence of a code cause. **Decline** remains available when there is no defect to address.

[Offline monitor tests](src/runtime/monitors.test.ts) use signed sample alerts, [redacted Sentry API responses](src/adapters/fixtures/monitor.json), workerd storage, the real triage tool and scripted model replies. They also load a [saved waiting ticket](src/runtime/fixtures/step-3-waiting.json) from the previous version.

### Find the source file

Sentry [manages code mappings](https://docs.sentry.io/integrations/source-code-mgmt/code-mappings/). For a GitHub project, the factory asks Sentry for the [source file](https://docs.sentry.io/api/integrations/get-a-source-code-link-for-a-stack-trace-frame/) of the innermost application frame. Each GitHub loop must [list at least one repository](factory.config.ts) with `github({ repos: ["owner/repo"] })`. Agents receive the mapped path only for a repository on that list.

If the mapping is missing, the file is unavailable or the repository is outside the loop, the ticket [shows a warning](docs/source-warning.png). Triage continues with the remaining evidence. Check **Project Settings → General → Connected Repositories** in Sentry. Tickets without application frames skip the lookup.

### Manage production monitors

The [Sentry setup stack](sentry.run.ts) manages only the [declared monitors](factory.config.ts). The starter declares none. The reference deployment includes the [Factory review monitor](#ask-the-factory-to-investigate-stopped-work) when that loop is configured. Its separate pagination monitor triggers when a production `books.page` span records `books.outcome:incorrect` at least once in an hour, even on HTTP 200. It recovers when the count returns to zero.

1. Edit the threshold or window in seconds in a pull request. Include the evidence for the change. Keep the logical name, project and monitor name stable.
2. From this directory run `pnpm sentry:plan --stage prod --detailed` with the [deployer credentials](.env.example). It reads live Sentry and the separate `CodingFactorySentry` state in R2. Compare the proposed changes with the PR.
3. After review, run `pnpm sentry:deploy --stage prod` and confirm the plan. Plan again to check for no changes. Keep the deployer's token outside the agent sandbox.

Declare one static high-priority threshold with `gt` or `lt` on a span, log or metric query. To list existing monitors and IDs, run `sentry api '/organizations/sentry-developer-experience/detectors/?project=4512575495143424'`.

- **Existing monitors stay in Sentry.** Reference them by name in the [hand-off](#hand-off-a-span-log-or-metric-monitor). A name collision stops the plan, even with `--adopt`.
- **If Alchemy loses its record**, restore the saved state or keep the monitor in Sentry and remove its declaration. To recreate an unused monitor, first confirm its ID and that no alerts depend on it, then delete it in Sentry and plan again.
- **Check the reported ID** if someone changed a monitor in Sentry. A missing, replaced or edited monitor blocks updates and deletion. Restore the last deployed settings before applying a reviewed change.
- **Removing a declaration deletes the monitor** this stack created. Remove its hand-off references first.

Deploying the Worker never applies this stack. To send the new monitor's issues to the factory, [configure the hand-off](#hand-off-a-span-log-or-metric-monitor) after the monitor exists. An empty list turns off automatic intake for that loop.

### Define the Factory

The [blueprint](factory/factory.yaml), [workers](factory/workers), skills, [scorer](factory/scorers/triage/scorer.md) and [benchmark](factory/benchmarks/triage/suite.yaml) use a subset of [Open Factory Spec 0.2.0](https://github.com/warpdotdev/open-factory-spec/blob/b1eb020dfc8de1c475c6bfdc8d2a9b6274370785/SPEC.md). The [loader](infra/definition.ts) reads this directory at build time. Vite embeds the three workers and their routes. Alchemy, Effect and the ticket objects still handle deployment, approvals, capacity, retries and storage.

To try a change without touching your deployment, run these commands from the cell. Choose a new directory for each export.

```sh
pnpm factory:export ../my-factory
# Edit the exported definition, then validate it.
pnpm factory:check ../my-factory
pnpm factory:bench --candidate ../my-factory
```

Import a reviewed directory directly with `export FACTORY_DIR=../my-factory`. Keep that setting for the check, plan and deploy. Use `unset FACTORY_DIR` to return to the checked-in version. The export contains only validated definition files. Keep credentials, issue contents and private hints out of them. Review instructions as carefully as code because the fixer can run shell commands. Change definitions between runs.

**Routing.** Each stage has an inline prompt and one of three workers. The triager is the foreman. Its typed verdict selects a route. In the default graph, `fix` and `instrument` go to the fixer. To get a report before authorizing instrumentation work elsewhere, change the instrument edge to `{ stage: end, when: instrument }`. The ticket posts findings without starting a sandbox. `report` and `decline` always end triage. Every change goes through the reviewer. `passed` allows a draft. Change the `sent_back` target to `end` to pause for a person instead of starting another paid round. Resume preserves the reviewer's feedback.

**Workers.** Keep the three worker names. Stage names can change with their references. Each worker inherits the default model unless its frontmatter overrides it. Triage supports the two listed Claude models. The other workers can use either Claude model or GPT. Shared skills live at `skills/<name>/SKILL.md`. A worker's [local skill](factory/workers/reviewer/skills/prove-regression/SKILL.md) replaces a shared skill with the same name. All effective skill bodies are included in the role instructions.

**Limits.** The `x-pi` extension sets a turn limit, selects built-in tools and can narrow the extension tools already granted in TypeScript with `extensions`. The submit tool is always present. The triager has no checkout. The reviewer can read and run commands in a separate clone. The fixer can also edit and write. Repository access comes from each [deployment loop](factory.config.ts), so the portable repository list is empty. The loader rejects unsupported files and fields, including arbitrary conditions, nested blueprints, runners, hooks and secret declarations. A different runtime must supply its own issue hand-off, tool implementations and repository access.

**Benchmark.** `pnpm factory:bench` runs pi-durable locally with scripted model replies. It checks the harness. Add `--live` with a dedicated `OPENROUTER_API_KEY` to compare real decisions, estimated cost in millionths of a dollar and elapsed milliseconds. This spends outside ticket budgets. The benchmark has no GitHub, Sentry or sandbox bindings. It sends the redacted [exception](factory/benchmarks/triage/tasks/book.yaml) and [monitor reading](factory/benchmarks/triage/tasks/monitor.yaml) in separate trials. By default it compares the configured triager with Sonnet. With `--candidate`, both definitions run on the original suite and answer key. The scorer checks the submitted verdict and, for a change, the target repository. Its Markdown explains the rule. The `x-pi` fields specify what to match. A failed submission or wrong decision makes the command exit nonzero. To replay your own incident, copy a task, add its filename without the extension to the [suite](factory/benchmarks/triage/suite.yaml) and replace the title, prompt, success criteria and `x-pi` fields. Put the redacted event's `entries` or `occurrence` under `evidence`. Remove sensitive data before saving or sharing a task. Only triage is scored. Use the [ticket scenarios](#scenarios) to verify fixing, review and draft creation.

### Choose the model accounts

The [worker definitions](factory/workers) select a model. The [provider table](src/agents/models.ts) maps each supported model to its native ID and prices. To upgrade an older configuration, remove `provider: openrouter()`, the `openrouter` import, `agents` overrides and `rules.review`. The factory always runs its reviewer before handing you a draft. Use `MODEL_BASE_URL` for the OpenRouter endpoint.

The checker and deployments default to OpenRouter. Set `OPENROUTER_API_KEY` for that route. The checker can redirect it with `MODEL_BASE_URL`.

To use subscription API grants on a deployed stage, first check the receiving organizations in [Claude billing](https://platform.claude.com/spending/billing) and [OpenAI credit grants](https://platform.openai.com/settings/organization/billing/credit-grants). Create a dedicated Claude workspace and OpenAI project there. Set spend limits on each. Other apps can spend the same credits and usage after expiry or exhaustion can cost money.

Set `FACTORY_DIRECT_STAGE` to the exact stage name, such as `pr-123` for `--stage pr-123`, and supply both secrets to Alchemy. A different stage fails deployment. Clear this setting to use OpenRouter.

- `ANTHROPIC_API_KEY` pays for Claude models through Messages, including triage and fixing by default.
- `OPENAI_API_KEY` pays for GPT models through Responses, including review by default. Allow GPT-6.2 Sol and grant Responses write access.

Only the selected credentials are bound to the Worker. Direct requests use the providers’ own endpoints and never fall back to OpenRouter. Change routes with no agent commands running. Existing conversations pick up the new route on their next command. Rotate expiring keys by redeploying the same stage.

The board shows the route and estimated model spend. Provider balances and reset dates are separate. Sentry sign-in controls who operates the factory.

### Set up a preview

Follow the [installation guide](SELF_HOSTING.md) with `--stage pr-123` in place of `--stage prod`. Use your PR number. Set a separate operator encryption key, a read-only internal integration token and the OAuth callback printed for this preview. The Sentry deploy token needs `org:admin` and `team:admin` for cleanup. Alchemy checks for those scopes before creating resources.

```sh
pnpm stage:check --stage pr-123
pnpm stage:plan --stage pr-123
pnpm stage:deploy --stage pr-123
```

Previews use workers.dev and leave out the production review loop. They can spend real model credits and open draft PRs. Only production claims or comments on issues in Sentry. To share a GitHub App across previews, supply its ID and private key on deploy. A preview integration token needs `org:read`, `project:read` and `event:read`.

### Watch and act

Once health reports `ready`, assign an issue in a configured project to `factory` in production or `factory-pr-<N>` in a preview. The starter requires this assignment to open a ticket.

The Effect UI board refreshes every five seconds. Each page groups up to 20 tickets by who acts next. **Needs you** shows the next decision for each draft PR, paused ticket or failed release check. Open a draft and choose **Review on GitHub** to review the code and tests. The reviewer agent checks the patch before handing it to a person. It cannot merge it. **In progress** includes queued work and drafts still opening on GitHub. **Finished** includes merged, resolved, reported, declined and abandoned tickets. Search and project filters apply to this page. Spend and review slots cover the whole stage.

[Capacity](src/runtime/capacity-object.ts) saves the ticket list and totals when they change. The board and weekly review read that list in order of the latest request or cancellation for each ticket. Older stages import waiting, granted and cancelled requests once.

![The board with ten example tickets across four projects, including a draft awaiting human review, a paused fix and a failed release check](docs/factory-ui.png)

Open a card for recent activity, budget and links to the issue, agent conversation and any pull request. Press `/` to search this page. Use the arrow keys to move between cards and Escape to return to the board. Draft hints stay in this tab while switching tickets.

On a paused ticket, **Resume** can pass a hint and grants a fresh budget on the same attempt. Press ⌘ Enter or Ctrl Enter in the hint field to resume. **Ignore** asks for confirmation before abandoning the ticket and scheduling branch and PR cleanup. It leaves the Sentry issue unchanged. Rules, models and repositories stay in [git](factory.config.ts).

Remove the preview with `pnpm stage:destroy --stage pr-<N> --yes` after the PR merges. Delete its separate OAuth application in [Sentry Account Settings](https://sentry.io/settings/account/api/applications/). An integration that the deploy token cannot delete is disabled and needs an org admin for removal. If you supplied an existing GitHub App or a separate integration token, manage those credentials separately.

The ticket key joins all attempts into one Sentry conversation. Each role submission has a [run record](src/agents/run.ts) keyed by its command ID. Redelivery returns the saved result. **Agent runs** summarizes the current attempt. To compare attempts, open **Recent activity** and expand a run to see the model, spend, outcome, version and commit. The version identifies the role instructions, tools, model, turn limit and runtime versions. The board loads the latest 20 entries. **Earlier activity** reads the next 20 without losing a draft hint. The board omits prompts, input hashes, raw logs and hints.

The [Ticket object](src/runtime/ticket-object.ts) still wakes from its saved state. Each write appends an accepted delivery, dispatch or result to a [private journal](src/runtime/ticket-journal.ts) in the same transaction. Its first entry saves the previous record, including pending commands and reservations. The [replay function](src/machines/ticket-history.ts) reconstructs that record at the end of the journal without calling an agent, Sentry, GitHub or Capacity. Replay starts at the upgrade for existing tickets. It cannot recover activity already discarded by an older version. The journal can contain comments, hints and agent results and stays in the ticket’s storage.

[Resume and Ignore](src/core/ticket-control.ts) share an Effect schema across the form and Worker. The signed-in operator must send the ticket key and its current revision. The ticket checks both before granting a new budget or abandoning work.

### Extend a loop

Use the [public API](src/factory.ts) from [the factory config](factory.config.ts). The three [examples](extensions/) are opt-in. The same TypeScript check runs locally and in CI. For example, add a read tool to the factory and a check and a notification to the existing `apps` loop.

```ts
import { on } from "./src/factory.ts";
import { featureFlag } from "./extensions/feature-flag.ts";
import { securityScan } from "./extensions/security-scan.ts";

// At the top level of defineFactory
tools: [featureFlag({ pagination: true })],

// Inside loops.apps
afterFix: [securityScan],
reactions: [
  on("pr_open", "announce", async ({ id, ticketKey, prNumber }) => {
    console.log("Draft ready", { id, ticketKey, prNumber });
  }),
],
```

- [The scan](extensions/security-scan.ts) checks added lines for a private key header. `defineStep` runs inside the durable fixer command, before the commit becomes eligible for push. A rejection records the cost and stops the ticket. Resume gives the fixer another try with your hint. A thrown error retries the command. Use the supplied `commandId` to deduplicate external calls. The built-in runner reads up to 256 KiB of the proposed text diff. A larger patch fails the read. This example checks the final diff, so keep repository secret protection enabled too.
- [The flag tool](extensions/feature-flag.ts) reads a snapshot shared by the configured roles across loops. `defineTool` takes a Zod object for the arguments. Use JSON-compatible inputs and return text safe for the model and its trace. Pi gives the fixer and reviewer only the tools selected for their roles. The triager must submit a decision in a single call.
- `on` runs when a ticket enters the named state. `pr_open` waits for the forge to confirm the draft. The ticket saves the notification with the transition and continues without waiting for the receiver. Use `id` as the receiver's idempotency key and pass `signal` to fetch. Throw on a failed response. The Worker logs the id and attempt, then tries again up to twice. Replaying history sends nothing.

### Connect another system

Keep the stage's Sentry sign-in and GitHub setup. To **add** [the read-only Linear source](extensions/linear.ts), import `linear` from `./extensions/linear.ts`. Add `extensionSecrets: ["LINEAR_API_KEY", "LINEAR_SIGNING_SECRET"]` to the factory and another loop under `loops`.

```ts
catalog: {
  source: linear("ENG", "<assignee UUID>"),
  forge: github({ repos: ["owner/catalog"] }),
  runner: cloudflareSandbox(),
},
```

Supply the stage's own `FACTORY_EXT_LINEAR_API_KEY` and `FACTORY_EXT_LINEAR_SIGNING_SECRET` to Alchemy. Use a read-only [Linear API key](https://linear.app/developers/graphql) and a team [Issue webhook](https://linear.app/developers/webhooks) at `https://<stage>/api/webhooks/linear`. Assign an issue to that user. The example verifies the signed delivery, reads the current issue and tracks completion or cancellation. It never reassigns or comments on the issue. The ticket `linear:ENG-12` uses branch `factory/linear/ENG-12` in production. GitHub callbacks recover the original key. See [an example ticket on the board](docs/linear-ticket.png) from the local Worker test.

The [extension interfaces](src/core/extensions.ts) are plain TypeScript. Each custom source owns one loop and one webhook route. For another team on a separate loop, use a distinct route and the same prefix in its ticket keys. Multiple loops can share the same forge object and repository list. A source or forge verifies the signature and decodes the request on its own route. The factory routes the result to the ticket and checks the project or repository and stage. `defineForge` supplies PR operations and links. Pair it with `defineRunner` for a checkout with the right credentials. A custom runner using the built-in Pi agents also supplies a pi-env connection. `defineAgentRuntime` supplies all three roles, including polling, cancellation and final cost collection. Reopen the same checkout by ticket key and the same agent operation by command id.

Extensions are trusted Worker code. Keep secrets out of the config, tool results and failure reasons. Deploy only reviewed extensions. Stage setup, budgets, journal replay and the board stay with the factory.

## Gaps

[sentry-manual.yaml](sentry-manual.yaml) has these entries:

- Gaps: `conversation-id-hook` (the ticket key written as pi-durable's provider session id, so it becomes `gen_ai.conversation.id`), `trace-propagation-bindings` (the Durable Object bindings Sentry's Vite plugin can't find without a wrangler config), and `webhook-ignores-unsampled-parent` (Sentry's webhooks arrive with an unsampled trace header, so the cell samples that route itself).
- App choices include ticket attributes, transition logs, operator errors, the rollover monitor and `factory-sign-in` for operator access and conversation links.
- The [failed-tool gap](../../../docs/system/drafts/pi-durable-tool-error-type.md) records the missing `error.type` attribute. A missing error status still fails the check.
- Still to settle: `cloudflare-baseline-wrap` (the baseline `withSentry` wrap, marked until the ledger lint recognizes it).

`agent-name-per-role` distinguishes the three agents in Sentry.

## Gotchas

- **Preview cleanup.** If Sentry denies deletion, destroy fails. It tries to turn off deliveries to the retired Worker. Restore the deployer's permissions and repeat the same destroy command.
- **Incomplete setup drops webhooks.** A delivery received before `ready` is acknowledged and dropped. Assign the issue again after setup.
- **Alerts fire late:** the hand-off alert's "seen 3 times within an hour" filter is checked when an event arrives, so it fires on the third event of a new issue, not the first.
- **No content-capture env vars:** Following `docs/system/baseline.md` and `PRD.md` Section 7.3, prompt/completion capture uses the SDK default and reads no environment variable.
- **Sentry's Vite plugin needs `wrangler`:** `@sentry/cloudflare/vite` imports it even though nothing here runs Wrangler, so it stays a dev dependency.
- **Alchemy state lives in R2 through a small backend:** [The state store](infra/r2-state.ts) uses the configured R2 bucket and encrypts secrets with `ALCHEMY_STATE_PASSPHRASE`. R2's REST API ignores conditional headers, so two deploys of one stage at once could overwrite each other. Deploy each stage from one place at a time; the deploy workflow planned in PRD section 14 will hold one deploy per stage with a concurrency group.
- **Self-contained lockfile:** Always install and run commands inside `examples/coding-factory/js-pi-durable/` rather than at the repository root.

## Verify a production fix

Set `releaseCheck` on a loop to check a specific Sentry project and repository after production fixes. Omit it to skip this step. If you remove a check during a rollout, the next scheduled observation stops monitoring and the board shows **Release check removed** with the last reading. The [fixture configuration](reference.ts) selects span fields, explains how to probe the release in the draft PR and turns grouped counts into a result and a short summary for the board. The [factory](src/core/production.ts) schedules observations and handles missing traffic, failures and acknowledgment.

A Sentry issue can resolve when a release is registered. That says nothing about which requests succeeded. The [fixture change](https://github.com/getsentry/coding-factory-fixture/pull/6) adds two independent checks. The server records whether it returned the expected IDs, and a client can probe the HTTP response.

1. Deploy the instrumented fixture with the fixture project's DSN. Set `SENTRY_ENVIRONMENT=production` and `SENTRY_RELEASE` to the full GitHub merge SHA. Run the service with Node 24.2 or newer after `npm ci`. Keep rehearsal traffic on `coding-factory-fixture-check` with a separate environment.
2. Run `npm run probe -- https://your-fixture.example` from the fixture checkout. The first page is a control. The last request needs the two remaining books. A successful empty response is a failure.
3. Open the merged ticket on the board. Every new **fix** merge in the production fixture gets the same [pagination check](reference.ts), even if the ticket was about another bug. It answers whether this release still serves books correctly. Check the original issue separately. The Ticket alarm queries the exact release, project, environment and span operation in [Sentry Explore](https://docs.sentry.io/api/explore/query-explore-events-in-table-format/). The first check runs after two minutes, then every ten minutes for the first hour and hourly until a day after merge. A later deployment or a release named differently needs a separate check.

The [fixture check](reference.ts) requires a correct first page and a correct oversized page with no observed failures. This is a smoke check for the fixture. It does not establish a production error rate or latency improvement. A crash or a wrong answer opens **Needs you**, even after an earlier success. No traffic stays pending and missing evidence after a day needs attention. An unavailable query keeps the last verified reading and its time if one exists. Otherwise the board shows that the query failed.

After investigating a failed or inconclusive result, choose **Acknowledge and move to Finished**. The ticket keeps the original result and acknowledgment time. This action cannot deploy, roll back, resolve an issue or grant a budget.

[See a sample failed release check](docs/verification.png). To repeat the demonstration restore only the [planted pagination loop](https://github.com/getsentry/coding-factory-fixture/blob/49def366e2a2b4b746dcfe3f31b36429e7340134/src/books.ts#L14-L16). Resetting the entire checkout to its historical baseline would remove the tracing code.

## Improve an agent

Capacity updates **Agent runs** at its daily UTC rollover using seven days of saved activity. It inspects up to 30 tickets from the saved ticket list, reports coverage and groups recorded runs by role and version. Time is the mean per run. Cost is estimated from model usage. Runs that failed or explicitly asked for help link to an example conversation. A reviewer asking for changes is a normal outcome. Empty coverage does not mean every run succeeded.

The [operator guide](../../../.factory/README.md) shows how to inspect the full conversation and the model cost by role through the signed-in CLI. No operator credentials enter a checkout. Changing a prompt, model, tool set or turn limit changes the recorded version. The first improvement addresses a [triager that answered without submitting a decision](https://sentry-developer-experience.sentry.io/explore/traces/trace/57ccb3970cd345b8bae706428110fbe1/). On both model routes Haiku requests the triage tool by name. Sonnet rejects forced tool selection. With either model a text-only reply cannot advance a ticket. Changes to the factory still require review.

### Ask the Factory to investigate stopped work

This deployment enables [Factory review](reference.ts) in production. Previews only watch the app and require access to the app repository. A review uses the same triager, fixer, reviewer, budget and draft PR flow as an application ticket. Its monitor watches only the production `apps` loop, so a stopped review cannot start another review.

1. The starter omits this loop. To add it, adapt the [reference loop](reference.ts) and [monitor declaration](factory.config.ts) to your agent project, repository and allowed paths. Keep the application loop named `apps` and the review loop named `factory`. The evidence reader matches the [exact monitor query](src/core/stuck-monitor.ts), and the monitor declaration looks for that review loop by name. Production setup requires GitHub App access to both repositories.
2. [Plan and deploy the production monitors](#manage-production-monitors) before deploying the Worker. To plan and deploy just the review monitor, append `--include StuckAppTickets` to each command. The hand-off alert needs the new monitor's ID. To turn the loop off, remove the entry, deploy the Worker, then update the monitor stack.
3. Three distinct app tickets entering `stuck` within one hour trigger one monitor incident. The Worker looks at the 100 newest matching transitions in that hour and selects the most recent trace per ticket. If it cannot find three, it pauses for investigation. If Sentry reopens a previously reported monitor issue as a regression, the Factory waits for a newer reading before running the triager again. Operators can also assign a specific Factory error to the team.
4. The monitor supplies three ticket keys, short outcome codes and trace links. When a command uses the last of the attempt budget, the next paid step pauses. For example, `budget_spent after run_fixer: change_submitted` means the fixer submitted a change and review has yet to run. A person can inspect the traces in Sentry. The agents receive no transcripts from those tickets. They should report unrelated causes and propose a tested change only for a shared problem. A [pre-push check](reference.ts) requires a test or replay change and limits edits to the [blueprint](factory/factory.yaml), worker instructions and local skills, TypeScript agent files, [scenario runner](scenarios/run.ts) and [scripted replies](emulate.yaml). A person reviews and merges any draft and checks the next week's results before resolving the monitor.

## Last live run

On December 16, 2026, three isolated fixture runs reached their test budgets after submitting a change. We sent their transition logs to production Sentry with the environment `factory-live-test`. The [monitor issue](https://sentry-developer-experience.sentry.io/issues/7902127100/) opened automatically and the triager reported the submissions. The original logs omitted the budget stop. A second set of three [labeled replays](https://sentry-developer-experience.sentry.io/explore/traces/trace/f00e591f57ae43bc996ba3263429a603/) reopened the issue. The [regression](https://sentry-developer-experience.sentry.io/explore/traces/trace/59965d168e3242baa310923b286ba5fc/) arrived while the Factory still showed the first report and Sentry still served the old reading.

After deploying the fix, we [replayed the regression webhook](https://sentry-developer-experience.sentry.io/explore/traces/trace/a4aed8a7644b40e9b5f25e7e76d7f9da/) with a new delivery ID. The [second review](https://sentry-developer-experience.sentry.io/explore/traces/trace/cf8f5c685db04447a43798db1feb01a7/) used the new hour of evidence and reported that all three fixers had submitted changes before their budgets ran out. It left the budget unchanged and opened no draft.

On December 15, 2026 (Toronto), the [last page failed](https://sentry-developer-experience.sentry.io/explore/traces/trace/034e88bc73ea43338383c63c2094443a/) on the deployed fixture. A manual assignment of [the issue](https://sentry-developer-experience.sentry.io/issues/7902018823/) started the Factory. After a review round, [the draft](https://github.com/getsentry/coding-factory-fixture/pull/7) merged. Sentry resolved the issue before the new container was serving. On [the deployed commit](https://github.com/getsentry/coding-factory-fixture/commit/01093b32e046f0f4725372aef757f888e9bcc670), the production query found two correct [first pages](https://sentry-developer-experience.sentry.io/explore/traces/trace/8ad47d3f146648b49189f4b8c10331c8/), three correct [last pages](https://sentry-developer-experience.sentry.io/explore/traces/trace/e5ac91f16198448e95a66bd09d3b9b80/) and no failed page spans. Three requests during container startup failed before reaching the app. They are outside the page check.

The same run exposed [a premature submission](https://sentry-developer-experience.sentry.io/explore/traces/trace/8b3a962faf484b4da759f3a1a58b0916/). The fixer recovered on its own, but the rejected submission created an exception. A supervised run with real models, a redacted event and an isolated checkout proposed returning a tool error. The [replay](emulate.yaml) checks the failed submission and its successful retry. This run used local Sentry and GitHub emulators.

On December 14, 2026 the deployed fixture produced [a paused fix](https://github.com/getsentry/coding-factory-fixture/pull/4) and [an automatic hand-off](https://github.com/getsentry/coding-factory-fixture/pull/5). The first resumed at review with the same commit. The second [issue](https://sentry-developer-experience.sentry.io/issues/7900173945/) resolved when Sentry received the release containing the merge, then regressed on the next release. On the second attempt the triager stopped without submitting a decision. Both tickets were ignored after the test. The [fixture reset](https://github.com/getsentry/coding-factory-fixture/commit/614d843ddd3304f9d06430d8350d20db2172f03b) preserves CI.

To repeat the deployed test, follow [tests 1 and 3](PRD.md#16-tests) with permission for model spend and external writes. Give each run a fresh `RUN_ID`. After the merge, register a release for just the fixture project with the repository and merge SHA. Wait for resolution. Restore the planted bug, register the new commit as a later release and send the same fingerprint with that release in the event. A merge alone can leave Sentry waiting for a release.

After indexing, run `node scenarios/check-stuck.ts <ticket-key>` from this directory with the Sentry CLI signed in. It checks the [configured log query](factory.config.ts) against the last day of Factory transitions. Automatic hand-off from this monitor is not enabled.
