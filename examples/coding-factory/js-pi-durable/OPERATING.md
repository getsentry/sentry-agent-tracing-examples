# Operating the coding factory

This guide is for the people who deploy and run the factory as a service, at `https://factory.sentry.new` or on a preview stage. You do not need any of it to run the scenarios or to copy the tracing setup. For those, go back to the [README](README.md).

Run every command here from `examples/coding-factory/js-pi-durable/`. The folder has its own lockfile.

- [Set up a preview](#set-up-a-preview)
- [Watch and act](#watch-and-act)
- [Choose the model accounts](#choose-the-model-accounts)
- [Hand off a span, log or metric monitor](#hand-off-a-span-log-or-metric-monitor)
- [Find the source file](#find-the-source-file)
- [Manage production monitors](#manage-production-monitors)
- [Ask the Factory to investigate stopped work](#ask-the-factory-to-investigate-stopped-work)
- [Verify a production fix](#verify-a-production-fix)
- [Improve an agent](#improve-an-agent)
- [Extend a loop](#extend-a-loop)
- [Connect another system](#connect-another-system)

## Set up a preview

For a preview, set the deploy variables in [.env.example](.env.example). Before it creates anything, Alchemy checks whether the deployer's `SENTRY_AUTH_TOKEN` has `org:admin` to delete the integration and `team:admin` to delete the team. Keep this credential separate from the read-only preview Worker and checker tokens.

1. Supply the deploy credentials in [.env.example](.env.example). Set `FACTORY_OPERATOR_ID` to the numeric Sentry user ID of the person who may grant a fresh budget. To use your own account, read the `id` from `sentry api https://sentry.io/api/0/users/me/`. Only that user can sign in, with the organization in [the factory config](factory.config.ts).
2. Generate `FACTORY_ENCRYPTION_KEY` once with `openssl rand -hex 32`. Keep it in the stage's secret store across deploys. If you lose the key, the wizard's saved credentials become unreadable. For a shared preview App, supply `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` and the shared read-only `SENTRY_INTERNAL_TOKEN` to skip setup entirely.
3. In [Sentry Account Settings](https://sentry.io/settings/account/api/applications/), create a **Confidential** application for the stage. Save its client ID and secret as `SENTRY_OAUTH_CLIENT_ID` and `SENTRY_OAUTH_CLIENT_SECRET` immediately, because Sentry shows the secret only briefly. Set the authorized redirect URI to exactly `https://coding-factory-pr-<N>.sentry-internal.workers.dev/api/factory/callback` for a preview, or `https://factory.sentry.new/api/factory/callback` for production. Sentry requires a browser session to register an application. To run only webhooks, leave all three sign-in values unset.
4. Run `pnpm stage:deploy --stage pr-<N> --yes`. Alchemy creates a team, a hand-off alert per project, an internal integration, repository webhooks and the Worker.
5. Open the preview and choose **Sign in with Sentry**. Select the configured organization. Sign-in asks for `org:read` and creates a one-hour session. It never grants issue write access.
6. For missing credentials, follow the wizard. Name the GitHub App, install it only on the listed repositories and verify the installation. Enter the internal integration token once. A preview needs `org:read`, `project:read` and `event:read`. Use the shared **coding-factory previews (read token)** integration. Production uses its own integration and also requires `team:read` and `event:write`. The wizard rejects personal tokens, checks project access and permissions, and saves both credentials [encrypted in the stage](src/runtime/setup-object.ts). No redeploy is required.

Remove the preview with `pnpm stage:destroy --stage pr-<N> --yes` after the PR merges. Delete its separate OAuth application in [Sentry Account Settings](https://sentry.io/settings/account/api/applications/). An integration that the deploy token cannot delete is disabled, and an org admin must remove it. Shared GitHub Apps and integration tokens are managed separately. If Sentry denies a deletion, see the preview cleanup item in the README's [setup notes](README.md#setup-notes).

## Watch and act

Once health reports `ready`, assign an issue in `coding-factory-fixture-prod` to `factory-pr-<N>`, or let its hand-off alert fire. Previews can open draft PRs and spend the model budget. Only production claims issues or posts notes in Sentry.

The Effect UI board refreshes every five seconds. Each page groups up to 20 tickets by who acts next.

- **Needs you** holds paused tickets and pull requests ready for review.
- **In progress** includes queued work and drafts still opening on GitHub.
- **Finished** includes merged, resolved, reported, declined and abandoned tickets.

Search and project filters apply to this page. Spend and review slots cover the whole stage.

[Capacity](src/runtime/capacity-object.ts) saves the ticket list and totals when they change. The board and weekly review read that list in order of the latest request or cancellation for each ticket. Older stages import waiting, granted and cancelled requests once.

![The project board with seven example tickets, including a paused fix and a pull request ready for review](docs/factory-ui.png)

Open a card for recent activity, budget and links to the issue, agent conversation and any pull request. Use the arrow keys to move between cards and Escape to return to the board. Draft hints stay in this tab while you switch tickets.

On a paused ticket, **Resume** can pass a hint and grants a fresh budget on the same attempt. Press ⌘ Enter or Ctrl Enter in the hint field to resume. **Ignore** asks for confirmation before it abandons the ticket and schedules branch and PR cleanup. It leaves the Sentry issue unchanged. Rules, models and repositories stay in [git](factory.config.ts).

The ticket key joins all attempts into one Sentry conversation. Each role submission has a [run record](src/agents/run.ts) keyed by its command ID. Redelivery returns the saved result. Expand an activity entry to see the model, spend, outcome, version and commit. The version identifies the role instructions, tools, model, turn limit and runtime versions. The board loads the latest 20 entries. **Earlier activity** reads the next 20 without losing a draft hint. The board omits prompts, input hashes, raw logs and hints.

The [Ticket object](src/runtime/ticket-object.ts) still wakes from its saved state. Each write appends an accepted delivery, dispatch or result to a [private journal](src/runtime/ticket-journal.ts) in the same transaction. Its first entry saves the previous record, including pending commands and reservations. The [replay function](src/machines/ticket-history.ts) rebuilds that record at the end of the journal without calling an agent, Sentry, GitHub or Capacity. Replay starts at the upgrade for existing tickets. It cannot recover activity that an older version already discarded. The journal can contain comments, hints and agent results, and it stays in the ticket's storage.

[Resume and Ignore](src/core/ticket-control.ts) share an Effect schema across the form and Worker. The signed-in operator must send the ticket key and its current revision. The ticket checks both before it grants a new budget or abandons work.

## Choose the model accounts

The [role table](src/agents/models.ts) sets each agent's model and prices. To upgrade an older configuration, remove `provider: openrouter()`, the `openrouter` import, `agents` overrides and `rules.review`. The factory always runs its reviewer before it hands you a draft. Use `MODEL_BASE_URL` for the OpenRouter endpoint.

The checker and deployments default to OpenRouter. Set `OPENROUTER_API_KEY` for that route. The checker can redirect it with `MODEL_BASE_URL`.

**Subscription credits can cost money.** To use subscription API grants on a deployed stage, first check the receiving organizations in [Claude billing](https://platform.claude.com/spending/billing) and [OpenAI credit grants](https://platform.openai.com/settings/organization/billing/credit-grants). Create a dedicated Claude workspace and OpenAI project there. Set spend limits on each. Other apps can spend the same credits, and usage after the credits expire or run out can cost money.

Set `FACTORY_DIRECT_STAGE` to the exact stage name, such as `pr-123` for `--stage pr-123`, and supply both secrets to Alchemy. A different stage fails deployment. Clear this setting to use OpenRouter.

- `ANTHROPIC_API_KEY` pays for triage and fixing through Claude Messages.
- `OPENAI_API_KEY` pays for review through OpenAI Responses. Allow GPT-6.2 Sol and grant Responses write access.

Only the selected credentials are bound to the Worker. Direct requests use the providers' own endpoints and never fall back to OpenRouter. Change routes with no agent commands running. Existing conversations pick up the new route on their next command. Rotate expiring keys by redeploying the same stage.

The board shows the route and estimated model spend. Provider balances and reset dates are separate. Sentry sign-in controls who operates the factory.

## Hand off a span, log or metric monitor

In [the factory settings](factory.config.ts), put the exact names of existing Sentry monitors in the project's `takeIssuesFrom` list. Alchemy looks them up during planning and fails if a name is missing or ambiguous. Only the hand-off alert changes. The default still watches Issue Stream and requires three events in an hour.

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

The [Sentry setup stack](sentry.run.ts) manages only declared monitors. It includes the [Factory review monitor](#ask-the-factory-to-investigate-stopped-work) when that loop is configured. The separate pagination monitor triggers when a production `books.page` span records `books.outcome:incorrect` at least once in an hour, even on HTTP 200. It recovers when the count returns to zero.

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

This deployment enables [Factory review](factory.config.ts) in production. Previews watch only the app and require access to the app repository. A review uses the same triager, fixer, reviewer, budget and draft PR flow as an application ticket. Its monitor watches only the production `apps` loop, so a stopped review cannot start another review.

1. For a new deployment, install the GitHub App on both repositories, or remove `factory: factoryReview,` from `loops` in [the configuration](factory.config.ts) before planning. Production setup stops if the App cannot read a configured repository. Keep credentials in deployment secrets.
2. [Plan and deploy the production monitors](#manage-production-monitors) before you deploy the Worker. To plan and deploy just the review monitor, append `--include StuckAppTickets` to each command. The hand-off alert needs the new monitor's ID. To turn the loop off, remove the entry, deploy the Worker, then update the monitor stack.
3. Three distinct app tickets that enter `stuck` within one hour trigger one monitor incident. The Worker looks at the 100 newest matching transitions in that hour and selects the most recent trace per ticket. If it cannot find three, it pauses for investigation. If Sentry reopens a previously reported monitor issue as a regression, the Factory waits for a newer reading before it runs the triager again. Operators can also assign a specific Factory error to the team.
4. The monitor supplies three ticket keys, short outcome codes and trace links. When a command uses the last of the attempt budget, the next paid step pauses. For example, `budget_spent after run_fixer: change_submitted` means the fixer submitted a change and review has yet to run. A person can inspect the traces in Sentry. The agents receive no transcripts from those tickets. They should report unrelated causes and propose a tested change only for a shared problem. A [pre-push check](factory.config.ts) requires a test or replay change, and limits edits to the example's TypeScript agent files, [scenario runner](scenarios/run.ts) and [scripted replies](emulate.yaml). A person reviews and merges any draft, and checks the next week's results before resolving the monitor.

### Repeat the deployed test

1. Get permission for model spend and external writes. Then follow [tests 1 and 3](PRD.md#16-tests). Give each run a fresh `RUN_ID`.
2. After the merge, register a release for just the fixture project, with the repository and merge SHA. Wait for resolution. A merge alone can leave Sentry waiting for a release.
3. Restore the planted bug, register the new commit as a later release, and send the same fingerprint with that release in the event.
4. After indexing, run `node scenarios/check-stuck.ts <ticket-key>` from this folder with the Sentry CLI signed in. It checks the [configured log query](factory.config.ts) against the last day of Factory transitions. Automatic hand-off from this monitor is not enabled.

## Verify a production fix

Set `releaseCheck` on a loop to check a specific Sentry project and repository after production fixes. Omit it to skip this step. If you remove a check during a rollout, the next scheduled observation stops monitoring, and the board shows **Release check removed** with the last reading. The [fixture configuration](factory.config.ts) selects span fields, explains how to probe the release in the draft PR, and turns grouped counts into a result and a short summary for the board. The [factory](src/core/production.ts) schedules observations and handles missing traffic, failures and acknowledgment.

A Sentry issue can resolve when a release is registered. That says nothing about which requests succeeded. The [fixture change](https://github.com/getsentry/coding-factory-fixture/pull/6) adds two independent checks. The server records whether it returned the expected IDs, and a client can probe the HTTP response.

1. Deploy the instrumented fixture with the fixture project's DSN. Set `SENTRY_ENVIRONMENT=production` and `SENTRY_RELEASE` to the full GitHub merge SHA. Run the service with Node 24.2 or newer after `npm ci`. Keep rehearsal traffic on `coding-factory-fixture-check` with a separate environment.
2. Run `npm run probe -- https://your-fixture.example` from the fixture checkout. The first page is a control. The last request needs the two remaining books. A successful empty response is a failure.
3. Open the merged ticket on the board. Every new **fix** merge in the production fixture gets the same [pagination check](factory.config.ts), even if the ticket was about another bug. It answers whether this release still serves books correctly. Check the original issue separately. The Ticket alarm queries the exact release, project, environment and span operation in [Sentry Explore](https://docs.sentry.io/api/explore/query-explore-events-in-table-format/). The first check runs after two minutes, then every ten minutes for the first hour, and hourly until a day after merge. A later deployment, or a release named differently, needs a separate check.

The [fixture check](factory.config.ts) requires a correct first page and a correct oversized page with no observed failures. It is a smoke check for the fixture. It does not establish a production error rate or latency improvement. A crash or a wrong answer opens **Needs you**, even after an earlier success. A check with no traffic stays pending, and missing evidence after a day needs attention. An unavailable query keeps the last verified reading and its time if one exists. Otherwise the board shows that the query failed.

After you investigate a failed or inconclusive result, choose **Acknowledge and move to Finished**. The ticket keeps the original result and acknowledgment time. This action cannot deploy, roll back, resolve an issue or grant a budget.

[See a sample failed release check](docs/verification.png). To repeat the demonstration, restore only the [planted pagination loop](https://github.com/getsentry/coding-factory-fixture/blob/49def366e2a2b4b746dcfe3f31b36429e7340134/src/books.ts#L14-L16). A reset of the entire checkout to its historical baseline would remove the tracing code.

## Improve an agent

Capacity updates **Agent runs** at its daily UTC rollover, using seven days of saved activity. It inspects up to 30 tickets from the saved ticket list, reports coverage, and groups recorded runs by role and version. Time is the mean per run. Cost is estimated from model usage. Runs that failed or explicitly asked for help link to an example conversation. A reviewer that asks for changes is a normal outcome. Empty coverage does not mean every run succeeded.

The [operator guide](../../../.factory/README.md) shows how to inspect the full conversation and the model cost by role through the signed-in CLI. No operator credentials enter a checkout. A change to a prompt, model, tool set or turn limit changes the recorded version. The first improvement addresses a [triager that answered without submitting a decision](https://sentry-developer-experience.sentry.io/explore/traces/trace/57ccb3970cd345b8bae706428110fbe1/). Both model routes now request the triage tool by name. Changes to the factory still require review.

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
