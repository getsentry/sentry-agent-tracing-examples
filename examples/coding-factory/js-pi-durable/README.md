# Coding Factory (`js-pi-durable`)

## What it is

A `coding-factory` cell built with TypeScript and `@sentry/cloudflare` for the `pi-durable` agent runtime on Cloudflare Durable Objects. Sentry issues arrive by webhook, pass through capacity-gated state machines (`triager`, `fixer`, and `reviewer`), and produce draft pull requests while keeping one Sentry Conversation per ticket key across attempts and restarts.

> [!NOTE]
> This cell currently implements **Steps 1 and 2** of [PRD.md](PRD.md): the cell scaffolding, core types, Loop 1 seam interfaces and pure state machines (Step 1), and three prototypes on a preview stage (Step 2, code in [src/proto/](src/proto/), results in [PRD.md section 21](PRD.md#21-step-2-results-2026-12-09)). The factory Worker and scenario runner arrive in Step 3.

## Scenarios

Planned scenarios declared in [example.yaml](example.yaml) (scenario runner added in Step 3):

- **`ticket`** (`pnpm scenario ticket`, 2 turns): Hand-off alert opens a ticket, fixes and opens a draft PR, merges, resolves, and handles a post-merge regression on a new attempt.
- **`ticket-restart`** (`pnpm scenario ticket-restart`, 1 turn, `modes: [emulated]`): Kills workerd and stops the sandbox mid-`fixer`, restarts, and completes without repeating finished pushes, notes, or PRs.
- **`stuck`** (`pnpm scenario stuck`, 2 turns): Hits the per-attempt budget cap, saves state in `stuck` with a note and pushed branch, and resumes in the same conversation on reassignment.
- **`decline`** (`pnpm scenario decline`, 1 turn): `triager` declines an unactionable issue and posts the reason without error status.
- **`tool-failure`** (`pnpm scenario tool-failure`, 1 turn): A sandbox command fails inside `fixer` and records the tool error telemetry.

## Entry points

- **Planned runtime entry (`entry: webhook`):** Incoming Sentry internal integration and GitHub App webhooks routed through `intakeWebhook` (`src/machines/intake.ts`) into per-ticket and capacity state machines (Worker HTTP routes wired in Step 3).
- **Step 1 verification entry points:** `pnpm typecheck`, `pnpm build`, `pnpm lint`, and `pnpm test` (property tests 4 and 5).
- **Step 2 prototype Worker** ([src/proto/worker.ts](src/proto/worker.ts)): `GET /` (the Effect UI factory-floor page), `GET /api/proto/status?tickets=A,B` (public, read-only), `POST /api/webhooks/sentry` (Sentry integration webhooks, checked against `SENTRY_WEBHOOK_SECRET`), and behind `Authorization: Bearer $PROTO_TOKEN`: `POST /api/proto/p1/command`, `/p1/resend`, `/p1/crash[?durable=1]`, `/p1/probe`, `GET /api/proto/p1/webhooks`, `POST /api/proto/p2/smoke`, and the WebSocket `GET /api/proto/p2/daemon` that relays pi-env's daemon.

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

Step 2 prototypes, from this directory, with Docker running and the variables in [.env.example](.env.example) set:

```bash
pnpm stage:deploy --stage pr-<N>          # prints the Worker URL; PROTO_TOKEN is in .alchemy/state/CodingFactory/pr-<N>/ProtoToken.json
curl -X POST -H "authorization: Bearer $PROTO_TOKEN" -H 'content-type: application/json' \
  "$PROTO_URL/api/proto/p1/command" \
  -d '{"ticketKey":"PROTO-1","commandId":"PROTO-1:a1:triager:1","prompt":"Say hi."}'
P2_WORKER_URL=$PROTO_URL pnpm proto:p2   # 29 conformance cases against the Cloudflare Container
pnpm stage:destroy --stage pr-<N>
```

End state: the command returns `status: "done"` with `result.accepted: true` and an answer in `result.text`, and Sentry shows a `gen_ai.invoke_agent` span with `gen_ai.conversation.id: PROTO-1`; `proto:p2` reports 29 passed.

Step 3 scenario runs (`pnpm scenario <name>`, via `tools/checker check examples/coding-factory/js-pi-durable`) will drive the Worker webhook entry point and verify `gen_ai.conversation.id = <ticket-key>`, `restart-no-repeat`, and `stuck-not-error`.

## Gaps

[sentry-manual.yaml](sentry-manual.yaml) lists three entries from Step 2: `conversation-id-hook` (the ticket key written as pi-durable's provider session id, so it becomes `gen_ai.conversation.id`), `trace-propagation-bindings` (the Durable Object bindings Sentry's Vite plugin can't find without a wrangler config), and `cloudflare-baseline-wrap` (the baseline `withSentry` wrap, marked until the ledger lint recognizes it). `piDurableIntegration` sets no `gen_ai.agent.name`; `agent-name-per-role` arrives in Step 3 with the three agents.

## Gotchas

- **Step 1 scope:** `pnpm scenario ...` scripts referenced in [example.yaml](example.yaml) are scaffolded for the `coding-factory` contract and will be implemented in Step 3 alongside the Cloudflare Worker runtime.
- **No content-capture env vars:** Following `docs/system/baseline.md` and `PRD.md` Section 7.3, prompt/completion capture uses the SDK default and reads no environment variable.
- **Sentry's Vite plugin needs `wrangler`:** `@sentry/cloudflare/vite` imports it even though nothing here runs Wrangler, so it stays a dev dependency.
- **Alchemy state is local for now:** the Sentry Dev account has no Secrets Store, which Alchemy's Cloudflare state store needs, so `alchemy.run.ts` keeps state in `.alchemy/` on the deploying machine.
- **Self-contained lockfile:** Always install and run commands inside `examples/coding-factory/js-pi-durable/` rather than at the repository root.

## Last live run

Pending — Step 1 covers the cell scaffold, pure state machines, and seam interfaces; the first live run happens after Step 3 runtime wiring.
