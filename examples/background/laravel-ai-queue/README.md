# Write stock reports in a Laravel AI queue worker

[All examples](../../../README.md#choose-an-example) · [How tracing works](#how-tracing-works) · [Known gaps](#gaps)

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
3. The `ToolFailed` listener from the same file, until [the Laravel SDK handles failed tools](https://github.com/getsentry/sentry-laravel/pull/1287).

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

<details>
<summary>Live check, for maintainers</summary>

The live check calls OpenRouter and sends to the `background-laravel-ai-queue` project. It reads the OpenRouter key from the team's 1Password and the Sentry credentials from a logged-in `sentry` CLI, as described in [live mode](../../../docs/system/checker.md#3-live-mode). Add `--scenario` and a name from the table to run one.

```sh
pnpm --dir tools/checker live background/laravel-ai-queue --max-cost 0.03
```

Look for `PASS` and open the printed trace IDs in Sentry.

</details>

## Gaps

There are no expected failures. These items are recorded in the [manual instrumentation ledger](sentry-manual.yaml).

- The Laravel SDK starts a tool span but leaves it open when a tool throws (`failed-tool`). The [failure listener](bootstrap/app.php) records the exception class, finishes the tool span and restores its parent.
- The content settings, the job conversation ID and the untraced producer are app choices (`content-by-environment`, `conversation-id`, `job-traces`).
- The separate exception event is on the right trace but lacks the conversation tag. The SDK also still emits deprecated tool and reasoning attributes. The checker reports these as pending or advisory.

## Gotchas

- Only the worker traces the jobs. If the code that queues them were traced too, both jobs would share a parent span that is never sent.
- Each scenario creates and removes a temporary SQLite database.
- The driver sets `APP_ENV` for each scenario. All data is synthetic.

## Last live run

An independent run on 2026-12-15 UTC at [`2662493`](https://github.com/getsentry/sentry-agent-tracing-examples/commit/266249377761922fadba1b5729b36f1112756f7c) with `sentry/sentry-laravel` 4.31.0 returned **PASS+NOTES**. Sentry stored all 47 captured spans. OpenRouter charged $0.000839.

- [run job 1](https://sentry-developer-experience.sentry.io/explore/traces/trace/b107ad83575a4696978e25535b9299fb/) and [run job 2](https://sentry-developer-experience.sentry.io/explore/traces/trace/e4405ec8912240bcb2b6195466b552b0/) (22 spans)
- [tool-failure](https://sentry-developer-experience.sentry.io/explore/traces/trace/efd3f596c5534410b20d4eb4dd374369/) (14 spans)
- [production](https://sentry-developer-experience.sentry.io/explore/traces/trace/dd58e95ad18e447fbcea9e93aa86fd57/) (11 spans)

## Run it for real

Set `SENTRY_DSN` and `OPENROUTER_API_KEY` in your shell. These commands use paid model calls and send traces to your Sentry project. Start in the repository root.

```sh
cd examples/background/laravel-ai-queue
composer install
php scenario.php run
```

[`.env.example`](.env.example) lists the other variables, such as `SENTRY_TRACES_SAMPLE_RATE` and the optional `OPENROUTER_MODEL`. The driver prints each saved report.
