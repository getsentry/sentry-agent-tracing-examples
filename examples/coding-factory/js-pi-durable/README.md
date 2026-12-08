# Coding Factory (`js-pi-durable`)

## What it is

A `coding-factory` cell built with TypeScript and `@sentry/cloudflare` for the `pi-durable` agent runtime on Cloudflare Durable Objects. Sentry issues arrive by webhook, pass through capacity-gated state machines (`triager`, `fixer`, and `reviewer`), and produce draft pull requests while keeping one Sentry Conversation per ticket key across attempts and restarts.

> [!NOTE]
> This cell currently implements **Step 1** of [PRD.md](PRD.md): cell scaffolding, core types, Loop 1 seam interfaces, and the pure state machines with property tests 4 and 5. The Cloudflare Worker, Durable Object adapters, and scenario runner arrive in Steps 2–3.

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

Step 3 scenario runs (`pnpm scenario <name>`, via `tools/checker check examples/coding-factory/js-pi-durable`) will drive the Worker webhook entry point and verify `gen_ai.conversation.id = <ticket-key>`, `restart-no-repeat`, and `stuck-not-error`.

## Gaps

Step 1 contains only the baseline helper ([src/sentry/baseline.ts](src/sentry/baseline.ts)) and pure domain logic; [sentry-manual.yaml](sentry-manual.yaml) is currently empty (`[]`). Planned manual items documented in [PRD.md](PRD.md) Section 14 (`conversation-is-ticket`, `conversation-id-hook`, `agent-name-per-role`, `trace-propagation-bindings`, `ticket-attributes`, `transition-logs`, `vite-build-under-alchemy`) will be added alongside their marked code in Steps 2–3.

## Gotchas

- **Step 1 scope:** `pnpm scenario ...` scripts referenced in [example.yaml](example.yaml) are scaffolded for the `coding-factory` contract and will be implemented in Step 3 alongside the Cloudflare Worker runtime.
- **No content-capture env vars:** Following `docs/system/baseline.md` and `PRD.md` Section 7.3, prompt/completion capture uses the SDK default and reads no environment variable.
- **Self-contained lockfile:** Always install and run commands inside `examples/coding-factory/js-pi-durable/` rather than at the repository root.

## Last live run

Pending — Step 1 covers the cell scaffold, pure state machines, and seam interfaces; the first live run happens after Step 3 runtime wiring.
