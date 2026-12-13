# Coding Factory (`js-pi-durable`)

## What it is

A `coding-factory` cell built with TypeScript and `@sentry/cloudflare` for the `pi-durable` agent runtime on Cloudflare Durable Objects. Sentry issues arrive by webhook, pass through capacity-gated state machines (`triager`, `fixer`, and `reviewer`), and produce draft pull requests while keeping one Sentry Conversation per ticket key across attempts and restarts.

> [!NOTE]
> This cell implements **Steps 1, 2 and 3a** of [PRD.md](PRD.md). Step 3a is the real Worker: Sentry intake, the Ticket, Capacity and Issue Inbox Durable Objects driven by the Step 1 state machines, and the Alchemy stack on the Sentry Internal Cloudflare account. The agents arrive in Step 3b, so a ticket currently stops in `stuck` at `gather_evidence` ("This stage doesn't run evidence gathering yet"). Step 2's results are in [PRD.md section 21](PRD.md#21-step-2-results-2026-12-09).

## Scenarios

Planned scenarios declared in [example.yaml](example.yaml) (scenario runner added in Step 3):

- **`ticket`** (`pnpm scenario ticket`, 2 turns): Hand-off alert opens a ticket, fixes and opens a draft PR, merges, resolves, and handles a post-merge regression on a new attempt.
- **`ticket-restart`** (`pnpm scenario ticket-restart`, 1 turn, `modes: [emulated]`): Kills workerd and stops the sandbox mid-`fixer`, restarts, and completes without repeating finished pushes, notes, or PRs.
- **`stuck`** (`pnpm scenario stuck`, 2 turns): Hits the per-attempt budget cap, saves state in `stuck` with a note and pushed branch, and resumes in the same conversation on reassignment.
- **`decline`** (`pnpm scenario decline`, 1 turn): `triager` declines an unactionable issue and posts the reason without error status.
- **`tool-failure`** (`pnpm scenario tool-failure`, 1 turn): A sandbox command fails inside `fixer` and records the tool error telemetry.

## Entry points

- **`POST /api/webhooks/<source>`** ([src/worker.ts](src/worker.ts)): each ticket source's webhooks go to that source ([src/seams/ticket-source.ts](src/seams/ticket-source.ts)), which checks, decodes and hands them to the ticket. Sentry is the only source so far, at `/api/webhooks/sentry` ([src/runtime/sentry-source.ts](src/runtime/sentry-source.ts)). It checks `Sentry-Hook-Signature` on at most 256 KB of body, uses the `request-id` header as the delivery id, and decodes the delivery ([src/adapters/sentry-webhooks.ts](src/adapters/sentry-webhooks.ts)). Issue created, assigned (to the stage's team), resolved, ignored and reopened go straight to the issue's Ticket object. A hand-off alert (`event_alert`) or a comment names the issue only by number, so it goes to that issue's Issue Inbox object, which looks up the short ID (the ticket key) and passes it on. Issues from projects the stage doesn't watch are dropped. Past the source, nothing knows where a ticket came from: claiming, notes and status reads go back through the ticket's source, found from its key.
- **`GET /api/health`**: `{ stage, setup }`; `setup` is `ready` once the stage has its webhook secret and integration token.
- **`GET /`**: a minimal Effect UI page showing the same. The Factory UI arrives in Step 3d.
- **Prod** serves at `https://factory.sentry.new`; a preview stage `pr-<N>` at `https://coding-factory-pr-<N>.sentry-internal.workers.dev`.

## Driving it

Step 1 verification from `examples/coding-factory/js-pi-durable/`:

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm build
pnpm lint
pnpm test
```

Expected end state for Step 1: clean frozen-lockfile install, zero TypeScript or oxlint errors, and all property tests for the state machines (`src/machines/ticket-machine.test.ts`) and Capacity invariants (`src/machines/capacity-machine.test.ts`) passing.

For a preview, set the deploy variables in [.env.example](.env.example). Before creating anything, Alchemy checks whether the deployer's `SENTRY_AUTH_TOKEN` has `org:admin` to delete the integration and `team:admin` to delete the team. Keep this credential separate from the read-only preview Worker and checker tokens. Run from this directory.

```bash
pnpm stage:deploy --stage pr-<N> --yes   # creates team factory-pr-<N>, integration "coding-factory pr-<N>",
                                          # one hand-off alert per watched project, and the Worker
```

Two things need a person, once for all preview stages:

- **The GitHub App:** `node scripts/create-github-app.mjs <owner>/<repo>` opens a page that creates it and saves its key on your machine.
- **A Sentry token:** previews share the read token of the integration "coding-factory previews (read token)", set as `SENTRY_INTERNAL_TOKEN`.

With both set, `GET /api/health` returns `"setup": "ready"`.

Hand an issue to the stage by assigning a `coding-factory-fixture-prod` issue to the team `factory-pr-<N>`, or let the hand-off alert fire on an issue seen three times within an hour. End state: the Logs view of project `coding-factory-js-pi-durable` shows the ticket's transitions, for example

```
ticket CODING-FACTORY-FIXTURE-PROD-2 none -> waiting (assigned)
ticket CODING-FACTORY-FIXTURE-PROD-2 waiting -> triaging (capacity_granted)
ticket CODING-FACTORY-FIXTURE-PROD-2 triaging -> stuck (gather_evidence: needs_you_error)
dropped note_issue: preview stage: no writes to Sentry
```

and the webhook's trace has a `POST /api/webhooks/sentry` span with the Durable Object calls under it. Preview stages make no writes to Sentry issues; only `prod` claims issues and posts notes. Remove the stage with `pnpm stage:destroy --stage pr-<N> --yes` when its pull request merges.

Step 3 scenario runs (`pnpm scenario <name>`, via `tools/checker check examples/coding-factory/js-pi-durable`) will drive the webhook entry point and verify `gen_ai.conversation.id = <ticket-key>`, `restart-no-repeat`, and `stuck-not-error`.

## Gaps

[sentry-manual.yaml](sentry-manual.yaml) has these entries:

- Gaps: `conversation-id-hook` (the ticket key written as pi-durable's provider session id, so it becomes `gen_ai.conversation.id`), `trace-propagation-bindings` (the Durable Object bindings Sentry's Vite plugin can't find without a wrangler config), and `webhook-ignores-unsampled-parent` (Sentry's webhooks arrive with an unsampled trace header, so the cell samples that route itself).
- App choices: `ticket-attributes`, `transition-logs`, `needs-you-error` and `capacity-rollover-monitor`.
- Still to settle: `cloudflare-baseline-wrap` (the baseline `withSentry` wrap, marked until the ledger lint recognizes it).

`piDurableIntegration` sets no `gen_ai.agent.name`; `agent-name-per-role` arrives in Step 3b with the three agents.

## Gotchas

- **Scenarios not yet runnable:** the `pnpm scenario ...` scripts in [example.yaml](example.yaml) arrive later in Step 3, with the Sentry emulator.
- **Preview cleanup.** If Sentry denies deletion, destroy fails. It tries to turn off deliveries to the retired Worker. Restore the deployer's permissions and repeat the same destroy command. The shared preview token stays in place.
- **Alerts fire late:** the hand-off alert's "seen 3 times within an hour" filter is checked when an event arrives, so it fires on the third event of a new issue, not the first.
- **No content-capture env vars:** Following `docs/system/baseline.md` and `PRD.md` Section 7.3, prompt/completion capture uses the SDK default and reads no environment variable.
- **Sentry's Vite plugin needs `wrangler`:** `@sentry/cloudflare/vite` imports it even though nothing here runs Wrangler, so it stays a dev dependency.
- **Alchemy state lives in R2 through a small backend:** Alchemy's own Cloudflare state store needs a Secrets Store role nobody on the team has, so [infra/r2-state.ts](infra/r2-state.ts) keeps state in the R2 bucket `coding-factory-alchemy-state` over the REST API, encrypted with `ALCHEMY_STATE_PASSPHRASE`. R2's REST API ignores conditional headers, so two deploys of one stage at once could overwrite each other. Deploy each stage from one place at a time; the deploy workflow planned in PRD section 14 will hold one deploy per stage with a concurrency group.
- **Self-contained lockfile:** Always install and run commands inside `examples/coding-factory/js-pi-durable/` rather than at the repository root.

## Last live run

Pending: no scenario has run yet. The scenarios arrive later in Step 3. The intake path was last checked by hand on stage `pr-44` on 2026-12-10 (the transitions shown under Driving it).
