# Operating the coding factory

This guide is for the people who deploy and run the factory as a service, at `https://factory.sentry.new` or on a preview stage. To install your own copy, start with [Run your own factory](SELF_HOSTING.md). You do not need any of it to run the scenarios or to copy the tracing setup. For those, go back to the [README](README.md).

Run every command here from `examples/coding-factory/js-pi-durable/`. The folder has its own lockfile.

- [Deploy production](#deploy-production)
- [Set up a preview](#set-up-a-preview)
- [Watch and act](#watch-and-act)
- [Define the Factory](#define-the-factory)
- [Choose the model accounts](#choose-the-model-accounts)
- [Hand off a span, log or metric monitor](#hand-off-a-span-log-or-metric-monitor)
- [Find the source file](#find-the-source-file)
- [Manage production monitors](#manage-production-monitors)
- [Ask the Factory to investigate stopped work](#ask-the-factory-to-investigate-stopped-work)
- [Verify a production fix](#verify-a-production-fix)
- [Improve an agent](#improve-an-agent)
- [Extend a loop](#extend-a-loop)
- [Connect another system](#connect-another-system)

## Deploy production

Merging a change in this folder to `main` deploys it to `https://factory.sentry.new`. The [deploy workflow](../../../.github/workflows/deploy-factory.yml) checks the merged code, plans, deploys and then checks the live site. One deploy runs at a time. To deploy again without a change, run the workflow by hand from `main`.

Two kinds of change stop the workflow before it deploys, until a person steps in:

- **A change to the Sentry or GitHub setup**, such as the team, the integration, a hand-off alert or a webhook. The workflow's credentials can only read those. Review the change, then run `pnpm stage:plan --stage prod` and `pnpm stage:deploy --stage prod` from your machine with your own credentials. Check that no workflow deploy is running first. [Production monitors](#manage-production-monitors) also stay manual.
- **Deleting or replacing the Worker, or deleting one of its Durable Objects.** That deletes the tickets it stores, so the [stack](alchemy.run.ts) refuses it in production. To do it on purpose, remove the protection in its own pull request first.

**To undo a deploy**, revert its pull request. The revert deploys like any other change. Rerunning an older run does not go back: it deploys the latest `main`.

The secrets live in the `factory-production` [environment](https://github.com/getsentry/sentry-agent-tracing-examples/settings/environments), which only runs on `main` can use. To rotate one, replace it there and run the workflow. Never replace `ALCHEMY_STATE_PASSPHRASE` or `FACTORY_ENCRYPTION_KEY`: saved data becomes unreadable.

## Set up a preview

Follow the [installation guide](SELF_HOSTING.md) with `--stage pr-123` in place of `--stage prod`. Use your PR number. Set a separate operator encryption key, a read-only internal integration token and the OAuth callback printed for this preview. The Sentry deploy token needs `org:admin` and `team:admin` for cleanup. Alchemy checks for those scopes before creating resources.

```sh
pnpm stage:check --stage pr-123
pnpm stage:plan --stage pr-123
pnpm stage:deploy --stage pr-123
```

Previews use workers.dev and leave out the production review loop. They can spend real model credits and open draft PRs. Only production claims or comments on issues in Sentry. To share a GitHub App across previews, supply its ID and private key on deploy. A preview integration token needs `org:read`, `project:read` and `event:read`.

Remove the preview with `pnpm stage:destroy --stage pr-<N> --yes` after the PR merges. Delete its separate OAuth application in [Sentry Account Settings](https://sentry.io/settings/account/api/applications/). An integration that the deploy token cannot delete is disabled and needs an org admin for removal. If you supplied an existing GitHub App or a separate integration token, manage those credentials separately.

## Watch and act

Once health reports `ready`, assign an issue in a configured project to `factory` in production or `factory-pr-<N>` in a preview. The starter requires this assignment to open a ticket.

Open a live ticket to answer two questions. The [guided tour](README.md#what-it-is) walks through both with recorded evidence.

- **Did the change work?** When the event has a trace, **Issue trace** opens the request the agents investigated. After merge, a configured [production check](#verify-a-production-fix) looks for evidence from the new release. A later failure brings the ticket back to **Needs you**.
- **How did the agents do?** **Agent runs** shows each recent decision in this attempt, how long it took and what it cost. **Agent traces** opens the ticket's Sentry conversation across attempts. Inspect the model and tool calls there, then [replay a failure](#improve-an-agent) before you change a worker.

The Effect UI board refreshes every five seconds. Each page groups up to 20 tickets by who acts next.

- **Needs you** shows the next decision for each draft pull request, paused ticket or failed release check. Open a draft and choose **Review on GitHub** to review the code and tests. The reviewer agent checks the patch first, but it can't merge it.
- **In progress** includes queued work and drafts still opening on GitHub.
- **Finished** includes merged, resolved, reported, declined and abandoned tickets.

Search and project filters apply to this page. Spend and review slots cover the whole stage.

[Capacity](src/runtime/capacity-object.ts) saves the ticket list and totals when they change. The board and weekly review read that list in order of the latest request or cancellation for each ticket. Older stages import waiting, granted and cancelled requests once.

![The board with ten example tickets across four projects, including a draft awaiting human review, a paused fix and a failed release check](docs/factory-ui.png)

Open a card for recent activity, budget and links to the issue, agent conversation and any pull request. Press `/` to search this page. Use the arrow keys to move between cards and Escape to return to the board. Draft hints stay in this tab while you switch tickets.

On a paused ticket, **Resume** can pass a hint and grants a fresh budget on the same attempt. Press ⌘ Enter or Ctrl Enter in the hint field to resume. **Ignore** asks for confirmation before it abandons the ticket and schedules branch and PR cleanup. It leaves the Sentry issue unchanged. Rules, models and repositories stay in [git](factory.config.ts).

The ticket key joins all attempts into one Sentry conversation. Each role submission has a [run record](src/agents/run.ts) keyed by its command ID. Redelivery returns the saved result. **Agent runs** summarizes the current attempt. To compare attempts, open **Recent activity** and expand a run to see the model, spend, outcome, version and commit. The version identifies the role instructions, tools, model, turn limit and runtime versions. The board loads the latest 20 entries. **Earlier activity** reads the next 20 without losing a draft hint. The board omits prompts, input hashes, raw logs and hints.

The [Ticket object](src/runtime/ticket-object.ts) still wakes from its saved state. Each write appends an accepted delivery, dispatch or result to a [private journal](src/runtime/ticket-journal.ts) in the same transaction. Its first entry saves the previous record, including pending commands and reservations. The [replay function](src/machines/ticket-history.ts) rebuilds that record at the end of the journal without calling an agent, Sentry, GitHub or Capacity. Replay starts at the upgrade for existing tickets. It cannot recover activity that an older version already discarded. The journal can contain comments, hints and agent results, and it stays in the ticket's storage.

[Resume and Ignore](src/core/ticket-control.ts) share an Effect schema across the form and Worker. The signed-in operator must send the ticket key and its current revision. The ticket checks both before it grants a new budget or abandons work.

## Define the Factory

The [blueprint](factory/factory.yaml), [workers](factory/workers), skills, [scorer](factory/scorers/triage/scorer.md) and [benchmark](factory/benchmarks/triage/suite.yaml) use a subset of [Open Factory Spec 0.2.0](https://github.com/warpdotdev/open-factory-spec/blob/b1eb020dfc8de1c475c6bfdc8d2a9b6274370785/SPEC.md). The [loader](infra/definition.ts) reads this directory at build time. Vite embeds the three workers and their routes. Alchemy, Effect and the ticket objects still handle deployment, approvals, capacity, retries and storage.

To try a change without touching your deployment, run these commands from this folder. Choose a new directory for each export.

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

**Benchmark.** `pnpm factory:bench` runs pi-durable locally with scripted model replies. It checks the harness. Add `--live` with a dedicated `OPENROUTER_API_KEY` to compare real decisions, estimated cost in millionths of a dollar and elapsed milliseconds. This spends outside ticket budgets. The benchmark has no GitHub, Sentry or sandbox bindings. It sends the redacted [exception](factory/benchmarks/triage/tasks/book.yaml) and [monitor reading](factory/benchmarks/triage/tasks/monitor.yaml) in separate trials. By default it compares the configured triager with Sonnet. With `--candidate`, both definitions run on the original suite and answer key. The scorer checks the submitted verdict and, for a change, the target repository. Its Markdown explains the rule. The `x-pi` fields specify what to match. A failed submission or wrong decision makes the command exit nonzero. To replay your own incident, copy a task, add its filename without the extension to the [suite](factory/benchmarks/triage/suite.yaml) and replace the title, prompt, success criteria and `x-pi` fields. Put the redacted event's `entries` or `occurrence` under `evidence`. Remove sensitive data before saving or sharing a task. Only triage is scored. Use the [ticket scenarios](README.md#scenarios) to verify fixing, review and draft creation.

## Choose the model accounts

The [worker definitions](factory/workers) select a model. The [provider table](src/agents/models.ts) maps each supported model to its native ID and prices. To upgrade an older configuration, remove `provider: openrouter()`, the `openrouter` import, `agents` overrides and `rules.review`. The factory always runs its reviewer before handing you a draft. Use `MODEL_BASE_URL` for the OpenRouter endpoint.

The checker and deployments default to OpenRouter. Set `OPENROUTER_API_KEY` for that route. The checker can redirect it with `MODEL_BASE_URL`.

**Subscription credits can cost money.** To use subscription API grants on a deployed stage, first check the receiving organizations in [Claude billing](https://platform.claude.com/spending/billing) and [OpenAI credit grants](https://platform.openai.com/settings/organization/billing/credit-grants). Create a dedicated Claude workspace and OpenAI project there. Set spend limits on each. Other apps can spend the same credits, and usage after the credits expire or run out can cost money.

Set `FACTORY_DIRECT_STAGE` to the exact stage name, such as `pr-123` for `--stage pr-123`, and supply both secrets to Alchemy. A different stage fails deployment. Clear this setting to use OpenRouter.

- `ANTHROPIC_API_KEY` pays for Claude models through Messages, including triage and fixing by default.
- `OPENAI_API_KEY` pays for GPT models through Responses, including review by default. Allow GPT-6.2 Sol and grant Responses write access.

Only the selected credentials are bound to the Worker. Direct requests use the providers' own endpoints and never fall back to OpenRouter. Change routes with no agent commands running. Existing conversations pick up the new route on their next command. Rotate expiring keys by redeploying the same stage.

The board shows the route and estimated model spend. Provider balances and reset dates are separate. Sentry sign-in controls who operates the factory.

## Hand off a span, log or metric monitor

In [the factory settings](factory.config.ts), put the exact names of existing Sentry monitors in the project’s `takeIssuesFrom` list. Alchemy looks them up during planning and fails if a name is missing or ambiguous. Only the hand-off alert changes. Omitting `takeIssuesFrom` selects Issue Stream with three events in an hour. The starter sets an explicit empty list to accept new issues by assignment only.

For a monitor that produces one event when it crosses its threshold, use `only: { seenAtLeast: 1, within: "1 hour" }`. This applies to **every** monitor in that loop. To keep a different threshold for errors, leave the loop's filter alone and point a separate Sentry alert on that project at the same integration.

The [inbox](src/runtime/issue-inbox-object.ts) maps a signed `metric_alert` to its issue through Sentry's [incident lookup](https://github.com/getsentry/sentry/blob/master/src/sentry/workflow_engine/endpoints/organization_incident_groupopenperiod_index.py). It checks that the issue is still unresolved and belongs to the named project. A normal issue assignment or `event_alert` can also bring in a monitor issue. A monitor recovery alert alone leaves the ticket running. Resolving the Sentry issue stops work and closes an unmerged draft, including an instrumentation draft.

The [evidence reader](src/adapters/sentry-evidence.ts) uses the monitor snapshot on the latest event. It asks [Sentry Explore](https://docs.sentry.io/api/explore/query-explore-events-in-timeseries-format/) for the six complete intervals before detection, scoped to that project, filter and environment. Transient errors retry. If the integration lacks access, the trend is recorded as missing. A measured zero stays zero. The board shows the trigger, reading and missing signals. Open **Issue** to inspect the evidence in Sentry. [See a sample monitor ticket](docs/monitor-ticket.png).

A monitor ticket offers these actions:

- **Report** posts findings to the issue in production without starting a sandbox.
- **Instrument** asks the fixer and reviewer to add and test the missing trace or log while leaving application behavior alone. The draft omits the automatic resolution instruction, so the issue stays open after merge.
- **Fix** still requires evidence of a code cause. **Decline** remains available when there is no defect to address.

[Offline monitor tests](src/runtime/monitors.test.ts) use signed sample alerts, [redacted Sentry API responses](src/adapters/fixtures/monitor.json), workerd storage, the real triage tool and scripted model replies. They also load a [saved waiting ticket](src/runtime/fixtures/step-3-waiting.json) from the previous version.

## Find the source file

Sentry [manages code mappings](https://docs.sentry.io/integrations/source-code-mgmt/code-mappings/). For a GitHub project, the factory asks Sentry for the [source file](https://docs.sentry.io/api/integrations/get-a-source-code-link-for-a-stack-trace-frame/) of the innermost application frame. Each GitHub loop must [list at least one repository](factory.config.ts) with `github({ repos: ["owner/repo"] })`. Agents receive the mapped path only for a repository on that list.

If the mapping is missing, the file is unavailable or the repository is outside the loop, the ticket [shows a warning](docs/source-warning.png). Triage continues with the remaining evidence. Check **Project Settings** > **General** > **Connected Repositories** in Sentry. Tickets without application frames skip the lookup.

## Manage production monitors

The [Sentry setup stack](sentry.run.ts) manages only the [declared monitors](factory.config.ts). The starter declares none. The reference deployment includes the [Factory review monitor](#ask-the-factory-to-investigate-stopped-work) when that loop is configured. Its separate pagination monitor triggers when a production `books.page` span records `books.outcome:incorrect` at least once in an hour, even on HTTP 200. It recovers when the count returns to zero.

1. Edit the threshold or window in seconds in a pull request. Include the evidence for the change. Keep the logical name, project and monitor name stable.
2. Run `pnpm sentry:plan --stage prod --detailed` with the [deployer credentials](.env.example). It reads live Sentry and the separate `CodingFactorySentry` state in R2. Compare the proposed changes with the PR.
3. After review, run `pnpm sentry:deploy --stage prod` and confirm the plan. Plan again to check for no changes. Keep the deployer's token outside the agent sandbox.

Declare one static high-priority threshold with `gt` or `lt` on a span, log or metric query. To list existing monitors and IDs, run `sentry api '/organizations/sentry-developer-experience/detectors/?project=4512575495143424'`.

- **Existing monitors stay in Sentry.** Reference them by name in the [hand-off](#hand-off-a-span-log-or-metric-monitor). A name collision stops the plan, even with `--adopt`.
- **If Alchemy loses its record**, restore the saved state, or keep the monitor in Sentry and remove its declaration. To recreate an unused monitor, first confirm its ID and that no alerts depend on it. Then delete it in Sentry and plan again.
- **Check the reported ID** if someone changed a monitor in Sentry. A missing, replaced or edited monitor blocks updates and deletion. Restore the last deployed settings before you apply a reviewed change.
- **Removing a declaration deletes the monitor** this stack created. Remove its hand-off references first.

Deploying the Worker never applies this stack. To send the new monitor's issues to the factory, [configure the hand-off](#hand-off-a-span-log-or-metric-monitor) after the monitor exists. The default remains Issue Stream.

## Ask the Factory to investigate stopped work

This deployment enables [Factory review](reference.ts) in production. Previews only watch the app and require access to the app repository. A review uses the same triager, fixer, reviewer, budget and draft PR flow as an application ticket. Its monitor watches only the production `apps` loop, so a stopped review cannot start another review.

1. The starter omits this loop. To add it, adapt the [reference loop](reference.ts) and [monitor declaration](factory.config.ts) to your agent project, repository and allowed paths. Keep the application loop named `apps` and the review loop named `factory`. The evidence reader matches the [exact monitor query](src/core/stuck-monitor.ts), and the monitor declaration looks for that review loop by name. Production setup requires GitHub App access to both repositories.
2. [Plan and deploy the production monitors](#manage-production-monitors) before you deploy the Worker. To plan and deploy just the review monitor, append `--include StuckAppTickets` to each command. The hand-off alert needs the new monitor's ID. To turn the loop off, remove the entry, deploy the Worker, then update the monitor stack.
3. Three distinct app tickets that enter `stuck` within one hour trigger one monitor incident. The Worker looks at the 100 newest matching transitions in that hour and selects the most recent trace per ticket. If it cannot find three, it pauses for investigation. If Sentry reopens a previously reported monitor issue as a regression, the Factory waits for a newer reading before it runs the triager again. Operators can also assign a specific Factory error to the team.
4. The monitor supplies three ticket keys, short outcome codes and trace links. When a command uses the last of the attempt budget, the next paid step pauses. For example, `budget_spent after run_fixer: change_submitted` means the fixer submitted a change and review has yet to run. A person can inspect the traces in Sentry. The agents receive no transcripts from those tickets. They should report unrelated causes and propose a tested change only for a shared problem.

### Review a single run

A ticket can finish successfully even when the agent took a shortcut. Open the application ticket and expand **Investigate an agent run** under **Agent runs**. Choose a recent run from the current attempt and describe what you observed. Leave secrets and transcripts out. [See the review form](docs/trace-review.png).

The signed-in operator can start this review in production when the `factory` loop is enabled. The Worker looks up the saved run ID, ticket and role in the first Sentry project on that loop. If Sentry has no matching trace yet, no work starts. The agents get the observation, the public run summary, the trace link and the names, statuses and durations of up to 100 recent tool calls. The evidence flags when the list reaches that limit. They get no shell commands or tool output from that trace.

The first submission starts a separate ticket with the normal budget. Submitting the same trace again opens that review and keeps the original observation. Findings stay on the review ticket. The application ticket and its Sentry issue stay unchanged.

### What a review can change

Both paths can propose a change anywhere inside `examples/coding-factory/js-pi-durable/`, including the sandbox runtime, sign-in, budgets and deployment code. They can also update the two generated tables in `docs/system/`. The [pre-push check](reference.ts) requires added lines in a `.test.ts` file, the [scenario runner](scenarios/run.ts) or the [scripted replay](emulate.yaml). The agents are asked to prove that the test fails before and passes after. The file check alone cannot prove that. A person reviews the draft, merges and deploys it, then checks later runs for the same behavior. For a stopped-work review, check the next week's results before you resolve the monitor.

### Repeat the deployed test

1. Get permission for model spend and external writes. Then follow [tests 1 and 3](PRD.md#16-tests). Give each run a fresh `RUN_ID`.
2. After the merge, register a release for just the fixture project, with the repository and merge SHA. Wait for resolution. A merge alone can leave Sentry waiting for a release.
3. Restore the planted bug, register the new commit as a later release, and send the same fingerprint with that release in the event.
4. After indexing, run `node scenarios/check-stuck.ts <ticket-key>` from this folder with the Sentry CLI signed in. It checks the [configured log query](factory.config.ts) against the last day of Factory transitions.

## Verify a production fix

Set `releaseCheck` on a loop to check a specific Sentry project and repository after production fixes. Omit it to skip this step. If you remove a check during a rollout, the next scheduled observation stops monitoring and the board shows **Release check removed** with the last reading. The [fixture configuration](reference.ts) selects span fields, explains how to probe the release in the draft PR and turns grouped counts into a result and a short summary for the board. The [factory](src/core/production.ts) schedules observations and handles missing traffic, failures and acknowledgment.

A Sentry issue can resolve when a release is registered. That says nothing about which requests succeeded. The [fixture change](https://github.com/getsentry/coding-factory-fixture/pull/6) adds two independent checks. The server records whether it returned the expected IDs, and a client can probe the HTTP response.

1. Deploy the instrumented fixture with the fixture project's DSN. Set `SENTRY_ENVIRONMENT=production` and `SENTRY_RELEASE` to the full GitHub merge SHA. Run the service with Node 24.2 or newer after `npm ci`. Keep rehearsal traffic on `coding-factory-fixture-check` with a separate environment.
2. Run `npm run probe -- https://your-fixture.example` from the fixture checkout. The first page is a control. The last request needs the two remaining books. A successful empty response is a failure.
3. Open the merged ticket on the board. Every new **fix** merge in the production fixture gets the same [pagination check](reference.ts), even if the ticket was about another bug. It answers whether this release still serves books correctly. Check the original issue separately. The Ticket alarm queries the exact release, project, environment and span operation in [Sentry Explore](https://docs.sentry.io/api/explore/query-explore-events-in-table-format/). The first check runs after two minutes, then every ten minutes for the first hour and hourly until a day after merge. A later deployment or a release named differently needs a separate check.

The [fixture check](reference.ts) requires a correct first page and a correct oversized page with no observed failures. This is a smoke check for the fixture. It does not establish a production error rate or latency improvement. A crash or a wrong answer opens **Needs you**, even after an earlier success. No traffic stays pending and missing evidence after a day needs attention. An unavailable query keeps the last verified reading and its time if one exists. Otherwise the board shows that the query failed.

After you investigate a failed or inconclusive result, choose **Acknowledge and move to Finished**. The ticket keeps the original result and acknowledgment time. This action cannot deploy, roll back, resolve an issue or grant a budget.

[See a sample failed release check](docs/verification.png). To repeat the demonstration, restore only the [planted pagination loop](https://github.com/getsentry/coding-factory-fixture/blob/49def366e2a2b4b746dcfe3f31b36429e7340134/src/books.ts#L14-L16). A reset of the entire checkout to its historical baseline would remove the tracing code.

## Improve an agent

Capacity updates **Agent runs** at its daily UTC rollover, using seven days of saved activity. It inspects up to 30 tickets from the saved ticket list, reports coverage, and groups recorded runs by role and version. Time is the mean per run. Cost is estimated from model usage. Runs that failed or explicitly asked for help link to an example conversation. A reviewer that asks for changes is a normal outcome. Empty coverage does not mean every run succeeded.

The [operator guide](../../../.factory/README.md) shows how to inspect the full conversation and the model cost by role through the signed-in CLI. No operator credentials enter a checkout. Changing a prompt, model, tool set or turn limit changes the recorded version. The first improvement addresses a [triager that answered without submitting a decision](https://sentry-developer-experience.sentry.io/explore/traces/trace/57ccb3970cd345b8bae706428110fbe1/). On both model routes Haiku requests the triage tool by name. Sonnet rejects forced tool selection. With either model a text-only reply cannot advance a ticket. Changes to the factory still require review.

## Extend a loop

Use the [public API](src/factory.ts) from [the factory config](factory.config.ts). The three [examples](extensions/) are opt-in. The same TypeScript check runs locally and in CI. For example, this adds a read tool to the factory, and a check and a notification to the existing `apps` loop.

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
- [The flag tool](extensions/feature-flag.ts) reads a snapshot shared by the configured roles across loops. `defineTool` takes a Zod object for the arguments. Use JSON-compatible inputs, and return text that is safe for the model and its trace. Pi gives the fixer and reviewer only the tools selected for their roles. The triager must submit a decision in a single call.
- `on` runs when a ticket enters the named state. `pr_open` waits for the forge to confirm the draft. The ticket saves the notification with the transition and continues without waiting for the receiver. Use `id` as the receiver's idempotency key and pass `signal` to fetch. Throw on a failed response. The Worker logs the id and attempt, then tries again up to twice. Replaying history sends nothing.

## Connect another system

Keep the stage's Sentry sign-in and GitHub setup. To **add** [the read-only Linear source](extensions/linear.ts), import `linear` from `./extensions/linear.ts`. Add `extensionSecrets: ["LINEAR_API_KEY", "LINEAR_SIGNING_SECRET"]` to the factory, and add another loop under `loops`.

```ts
catalog: {
  source: linear("ENG", "<assignee UUID>"),
  forge: github({ repos: ["owner/catalog"] }),
  runner: cloudflareSandbox(),
},
```

Supply the stage's own `FACTORY_EXT_LINEAR_API_KEY` and `FACTORY_EXT_LINEAR_SIGNING_SECRET` to Alchemy. Use a read-only [Linear API key](https://linear.app/developers/graphql) and a team [Issue webhook](https://linear.app/developers/webhooks) at `https://<stage>/api/webhooks/linear`. Assign an issue to that user. The example verifies the signed delivery, reads the current issue, and tracks completion or cancellation. It never reassigns or comments on the issue. The ticket `linear:ENG-12` uses branch `factory/linear/ENG-12` in production. GitHub callbacks recover the original key. See [an example ticket on the board](docs/linear-ticket.png) from the local Worker test.

The [extension interfaces](src/core/extensions.ts) are plain TypeScript. Each custom source owns one loop and one webhook route. For another team on a separate loop, use a distinct route and the same prefix in its ticket keys. Several loops can share the same forge object and repository list. A source or forge verifies the signature and decodes the request on its own route. The factory routes the result to the ticket and checks the project or repository and stage. `defineForge` supplies PR operations and links. Pair it with `defineRunner` for a checkout with the right credentials. A custom runner that uses the built-in Pi agents also supplies a pi-env connection. `defineAgentRuntime` supplies all three roles, including polling, cancellation and final cost collection. Reopen the same checkout by ticket key and the same agent operation by command id.

**Extensions are trusted Worker code.** Keep secrets out of the config, tool results and failure reasons. Deploy only reviewed extensions. Stage setup, budgets, journal replay and the board stay with the factory.
