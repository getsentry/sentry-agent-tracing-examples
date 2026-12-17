# Write stock reports in a Laravel AI queue worker

[All examples](../../../README.md#choose-an-example) · [How tracing works](#how-tracing-works) · [Run it](#driving-it)

## What it is

A warehouse queues a stock report for each item, such as "Check SKU CUP" and "Check SKU MUG." A Laravel database queue worker runs the `StockBriefing` agent from `laravel/ai`. The agent calls a `CheckStock` tool and writes a one-line report with a restock recommendation, which is saved in SQLite. In Sentry, each job is its own trace and conversation, even though one worker process handles both. In production, Sentry gets the model, token counts and timings but no prompts or replies.

[Run it locally](#driving-it) with PHP 8.3 or later (`pdo_sqlite`), Composer, Node 24 and pnpm. No accounts or keys required.

### How tracing works

- **Automatic.** Sentry's Laravel SDK starts a `queue.process` transaction for each job and traces the agent, its model calls and its tools. `sentry/sentry-laravel` 4.x records no prompts or replies unless you turn them on.
- **App code.** Queue listeners in [`bootstrap/app.php`](bootstrap/app.php) set the conversation ID to the job's UUID. They also finish a tool span when the tool throws and make the agent the parent of the next call again. [`config/sentry.php`](config/sentry.php) turns on prompts and replies only when `APP_ENV` is `local` or `staging`.
- **Delivery.** The PHP SDK sends each job's trace when the job finishes.

To copy this into your app, take these pieces.

1. The `data_collection` block in [`config/sentry.php`](config/sentry.php). It sets `gen_ai.inputs` and `gen_ai.outputs` from `APP_ENV`. It also turns off queue payloads, user details, request bodies, SQL bindings and local variables in error reports, because the shift lead's email could appear in any of them.
2. The `Queue::before` listener from [`bootstrap/app.php`](bootstrap/app.php), so each job gets its own conversation.
3. The `ToolFailed` listener in the same file. It marks the lookup as failed and puts the next model call back under the agent.

[`scenario.php`](scenario.php) and [`emulate.yaml`](emulate.yaml) exist only for the checks. The driver creates a temporary SQLite database, queues the jobs and starts the worker. It also turns off queue tracing while it queues the jobs. Your producer does not need that.

## Scenarios

| Scenario | What it plays | Run one offline from the repo root |
| --- | --- | --- |
| `run` | One worker writes two reports. CUP has 42 units and MUG has 7. Content is recorded. | `pnpm --dir tools/checker check background/laravel-ai-queue --scenario run` |
| `tool-failure` | MUG is low, so the agent looks up BOWL as a substitute. The BOWL lookup throws and the report marks BOWL unavailable. | `pnpm --dir tools/checker check background/laravel-ai-queue --scenario tool-failure` |
| `production` | The CUP report with `APP_ENV=production`. Content is not recorded. | `pnpm --dir tools/checker check background/laravel-ai-queue --scenario production` |

## Entry points

[The driver](scenario.php) calls `StockBriefing::make()->queue(…)` once per item. Then it runs `php artisan queue:work database --stop-when-empty --sleep=0 --tries=1` in a separate process. The worker runs [`StockBriefing`](app/Ai/StockBriefing.php), which calls [`CheckStock`](app/Ai/CheckStock.php). A completion callback writes the report. No web server or long-running queue is needed.

## Driving it

From a fresh clone, run these from the repo root. The offline check uses scripted model replies and Sentry Local, a local stand-in for Sentry, so it needs no keys.

```sh
composer install --working-dir=examples/background/laravel-ai-queue
pnpm --dir tools/checker install --frozen-lockfile
pnpm --dir tools/checker check background/laravel-ai-queue
```

Look for `PASS`. The checker writes the recorded model calls, captured envelopes and results under `runs/examples/background/laravel-ai-queue/<scenario>/`.

What each trace holds:

- `run` has two traces. Each has a `queue.process` root named for the stock report, with the agent, its model calls and the `CheckStock` lookup under one conversation ID per job. Both traces include messages.
- `tool-failure` has a `CheckStock` span for BOWL with error status and `error.type=RuntimeException`. The next model call sits beside it, under the agent.
- `production` keeps the model, tokens and timings. No AI content fields and no copy of the synthetic email `night-shift@example.com` reach the receiver.

## Setup notes

- Only the worker traces the jobs. If the code that queues them were traced too, both jobs would share a parent span that is never sent.
- Each scenario creates and removes a temporary SQLite database.
- The driver sets `APP_ENV` for each scenario. All data is synthetic.

## Run it for real

Set `SENTRY_DSN` and `OPENROUTER_API_KEY` in your shell. These commands use paid model calls and send traces to your Sentry project. Start in the repository root.

```sh
cd examples/background/laravel-ai-queue
composer install
php scenario.php run
```

[`.env.example`](.env.example) lists the other variables, such as `SENTRY_TRACES_SAMPLE_RATE` and the optional `OPENROUTER_MODEL`. The driver prints each saved report.
