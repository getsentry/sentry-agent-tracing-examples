# Sentry Agent Tracing Examples

Example AI-agent apps across agent types and languages that show how Sentry traces them with as little Sentry code as possible. Rules live in [`docs/system/`](docs/system/README.md); the matrix design and reasoning live in [`docs/examples-prd.md`](docs/examples-prd.md).

## Matrix cells and manual instrumentation ledger

See the generated summary in [`docs/system/ledger-table.md`](docs/system/ledger-table.md) and product questions in [`docs/system/decisions.md`](docs/system/decisions.md). For what each example gets from Sentry out of the box, across traces, errors, logs and metrics, and what it adds, see [`docs/sentry-coverage.md`](docs/sentry-coverage.md).

| Cell | Framework | Status | Description |
| --- | --- | --- | --- |
| [`examples/chat/js-ai-sdk/`](examples/chat/js-ai-sdk/) | Vercel AI SDK 7 + Next.js 16 | Migrated (Wave 0) | Acme Store shopping assistant with automatic Knex SQLite DB spans, tool failures, and `per-customer-opt-out` ZDR privacy pattern. |
| [`examples/channel-bot/js-eve/`](examples/channel-bot/js-eve/) | eve 1.10 | Migrated (Wave 1), live run pending | Mealbot, a DoorDash ordering Slack bot: threads as conversations across restarts, and the `per-channel-audience` privacy pattern. |
| [`examples/background/js-flue/`](examples/background/js-flue/) | Flue 2.3 | Migrated (Wave 1), live run pending | A pull request reviewer run by GitHub Actions: a lead agent and two subagents, one trace per run, delivered before the CLI exits. |
| [`examples/chat/python-pydantic-ai/`](examples/chat/python-pydantic-ai/) | pydantic-ai + FastAPI | Added (Wave 2) | Acme Store support agent over SQLite. |
| [`examples/classifier/python-typesafe/`](examples/classifier/python-typesafe/) | TypeSafe + pydantic-ai | Added (Wave 2) | An email inbox that decides, routes, answers and scores, and the `pii-redaction` privacy pattern. |
| [`examples/multi-agent/python-openai-agents/`](examples/multi-agent/python-openai-agents/) | OpenAI Agents SDK | Added (Wave 2) | A travel desk of three agents with handoffs, and the `drop-opted-out` privacy pattern. |
| [`examples/classifier/js-ai-sdk-decide/`](examples/classifier/js-ai-sdk-decide/) | Vercel AI SDK 7 + Fastify | Added (Wave 2) | An email inbox that decides, routes, answers and scores. |
| [`examples/multi-agent/js-mastra/`](examples/multi-agent/js-mastra/) | Mastra + Fastify | Added (Wave 2) | An event planner that asks two other agents. |
| [`examples/chat/laravel-ai/`](examples/chat/laravel-ai/) | `laravel/ai` | Added (Wave 2) | Acme Store support agent over SQLite, and the `per-customer-opt-out` privacy pattern. |
| [`examples/classifier/laravel-ai-classify/`](examples/classifier/laravel-ai-classify/) | `laravel/ai` | Added (Wave 2) | An email inbox that decides, routes, answers and scores. |

## Existing demos (being migrated into `examples/`)

| Directory | Framework | Status | Notes |
| --- | --- | --- | --- |
| [`storefront-commerce/`](storefront-commerce/) | — | Redirect stub | Moved to [`examples/chat/js-ai-sdk/`](examples/chat/js-ai-sdk/). |
| [`slack-agent-eve/`](slack-agent-eve/) | — | Redirect stub | Moved to [`examples/channel-bot/js-eve/`](examples/channel-bot/js-eve/). |
| [`github-harness-flue/`](github-harness-flue/) | — | Redirect stub | Moved to [`examples/background/js-flue/`](examples/background/js-flue/). |
| [`slack-agent-eve-otel/`](slack-agent-eve-otel/) | Eve (OTel) | Retiring in Wave 1 | OTLP baseline moves to Go and Rust cells. |
| [`mistral-support/`](mistral-support/) | `@mistralai/mistralai` | Stays at current path | Linked from the sentry.io Mistral cookbook page. |

## Checker and ledger tools

[`tools/checker/`](tools/checker/) runs every cell against [`emulate`](https://github.com/vercel-labs/emulate) in CI or live against OpenRouter and Sentry, captures envelopes and OTLP spans locally, evaluates [`docs/system/contracts.md`](docs/system/contracts.md) and [`docs/system/privacy.md`](docs/system/privacy.md), and lints the manual-instrumentation ledger:

```bash
pnpm --dir tools/checker install
pnpm --dir tools/checker check examples/chat/js-ai-sdk --mode emulated
pnpm --dir tools/checker ledger
```

## Dashboards

[`dashboards/llm-spend-per-user.sh`](dashboards/llm-spend-per-user.sh) builds an LLM spend dashboard and two spend alerts with the [Sentry CLI](https://docs.sentry.io/cli/):

```bash
./dashboards/llm-spend-per-user.sh <org-slug> <project-slug>
```
