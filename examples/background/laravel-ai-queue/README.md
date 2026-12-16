# Stock reports with a Laravel AI queue worker

## What it is

A warehouse queues a stock report for each item. A Laravel database worker runs the agent, checks a small stock list and saves the recommendation in SQLite. The example checks that two jobs handled by the same process have separate conversations and that production sends no prompts or replies.

### How tracing works

- **Automatic** — Sentry’s Laravel integration starts a transaction for each queued job and traces the agent, model calls and tools.
- **App code** — The [queue listeners](bootstrap/app.php) set the conversation ID from the job UUID, finish failed tool spans and restore the agent as the parent of the next call.
- **Delivery** — The PHP SDK sends each job’s trace separately. The [environment settings](config/sentry.php) enable AI content only when `APP_ENV` is `local` or `staging`.

## Scenarios

Run these commands from the repository root after installing the dependencies below.

| Scenario | Command | Expected result |
| --- | --- | --- |
| `run` | `pnpm --dir tools/checker run check background/laravel-ai-queue --mode emulated --scenario run` | One worker writes two reports. CUP has 42 units and MUG has 7. In local mode both traces include messages. |
| `tool-failure` | `pnpm --dir tools/checker run check background/laravel-ai-queue --mode emulated --scenario tool-failure` | MUG is low. A second lookup for a substitute, BOWL, throws. Its tool span has error status and `error.type=RuntimeException`. The report marks BOWL unavailable. |
| `production` | `pnpm --dir tools/checker run check background/laravel-ai-queue --mode emulated --scenario production` | The same CUP report keeps the model, tokens and timings. No AI content fields or copies of the synthetic shift lead's email reach the receiver. |

## Entry points

[The driver](scenario.php) calls `StockBriefing::make()->queue(…)` and starts `php artisan queue:work database --stop-when-empty --sleep=0 --tries=1` in a separate process. The worker invokes [StockBriefing](app/Ai/StockBriefing.php), which calls [CheckStock](app/Ai/CheckStock.php). A completion callback writes the report. No web server or persistent queue is needed.

## Driving it

Use PHP 8.3 or later with `pdo_sqlite`, Composer, Node 24 and pnpm. From the repository root, install and run all three scenarios against Sentry Local and scripted model replies. No credentials are needed.

```sh
composer install --working-dir=examples/background/laravel-ai-queue
pnpm --dir tools/checker install --frozen-lockfile
pnpm --dir tools/checker run check background/laravel-ai-queue --mode emulated
```

For real inference and hosted Sentry readback, run the following. The [live helper](../../../docs/system/checker.md#3-live-mode) obtains the credentials. Add `--scenario` followed by a name from the table to run one.

```sh
pnpm --dir tools/checker run live background/laravel-ai-queue --max-cost 0.75
```

Look for `PASS` and open the printed trace IDs in Sentry. Each `queue.process` root names the stock report. Expand the agent to see the model calls and tool lookups under one conversation ID per job. Compare the recorded calls, captured envelopes and results in `runs/examples/background/laravel-ai-queue/<scenario>/`.

## Gaps

There are no expected failures. Laravel's SDK starts a tool span but leaves it open when a tool throws. The [failure listener](bootstrap/app.php) records the exception class, finishes the tool span and restores its parent until [the Laravel SDK handles failed tools](https://github.com/getsentry/sentry-laravel/pull/1287). See the [manual instrumentation ledger](sentry-manual.yaml).

The separate exception event is on the right trace but lacks the conversation tag. The SDK also still emits deprecated tool and reasoning attributes. The checker reports these as pending or advisory.

## Gotchas

Each scenario creates and removes a temporary SQLite database. Only the worker traces the jobs. Tracing the fixture that schedules the batch would give both jobs a shared parent that never sends a span. The [worker setup](bootstrap/app.php) uses the queue job UUID as the conversation ID.

[The privacy settings](config/sentry.php) allow content only in `local` and `staging`. The driver sets `APP_ENV` separately for each scenario. These examples use synthetic data.

## Last live run

An independent run on 2026-12-15 UTC at [`2662493`](https://github.com/getsentry/sentry-agent-tracing-examples/commit/266249377761922fadba1b5729b36f1112756f7c) with `sentry/sentry-laravel` 4.31.0 returned **PASS+NOTES**. Sentry stored all 47 captured spans. OpenRouter charged $0.000839.

- [run job 1](https://sentry-developer-experience.sentry.io/explore/traces/trace/b107ad83575a4696978e25535b9299fb/) and [run job 2](https://sentry-developer-experience.sentry.io/explore/traces/trace/e4405ec8912240bcb2b6195466b552b0/) (22 spans)
- [tool-failure](https://sentry-developer-experience.sentry.io/explore/traces/trace/efd3f596c5534410b20d4eb4dd374369/) (14 spans)
- [production](https://sentry-developer-experience.sentry.io/explore/traces/trace/dd58e95ad18e447fbcea9e93aa86fd57/) (11 spans)
