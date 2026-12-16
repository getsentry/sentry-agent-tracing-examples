# Parcel audits with plain PHP

## What it is

A background CLI job uses [openai-php/client](https://github.com/openai-php/client) to check one parcel against a small carrier manifest and recommend a next step. The job runs twice in separate processes to check that the traces survive PHP exiting.

### How tracing works

- **Automatic** — The OpenAI PHP client makes the model requests. This example uses no automatic AI span instrumentation.
- **App code** — The [parcel job](parcel.php) wraps both model calls and the lookup in [PHP tracing helpers](instrument.php). They start a transaction per parcel, create the agent span and record messages, token counts and failures.
- **Delivery** — The Sentry PHP SDK sends the transaction with its child spans when the job finishes.

## Scenarios

Run these commands from the repository root after the install below.

| Scenario | Command | Expected result |
| --- | --- | --- |
| `run` | `pnpm --dir tools/checker run check background/php-openai --mode emulated --scenario run` | P1042 was delivered and P1093 is delayed. The two jobs have different traces and conversations. |
| `tool-failure` | `pnpm --dir tools/checker run check background/php-openai --mode emulated --scenario tool-failure` | P9999 is missing. The lookup span has error status and `error.type=OutOfBoundsException`. The agent still reports the failed lookup. |

## Entry points

[The CLI](parcel.php) accepts a single parcel ID, for example `php parcel.php P1042` from this directory. [The scenario driver](scenario.php) runs the CLI and checks the entire report. Running the CLI directly requires an exported `OPENROUTER_API_KEY` and a `SENTRY_DSN` to send traces. See [the environment settings](.env.example).

## Driving it

Use PHP 8.3 or later, Composer, Node 24 and pnpm. From the repository root, install and check both scenarios with Sentry Local and scripted model replies. No credentials are needed.

```sh
composer install --working-dir=examples/background/php-openai
pnpm --dir tools/checker install --frozen-lockfile
pnpm --dir tools/checker run check background/php-openai --mode emulated
```

For real inference and hosted Sentry readback, run the following. The [live helper](../../../docs/system/checker.md#3-live-mode) obtains the credentials. Add `--scenario run` or `--scenario tool-failure` to run one.

```sh
pnpm --dir tools/checker run live background/php-openai --max-cost 0.75
```

Look for `PASS` and inspect the printed traces in Sentry. Under `audit-parcel`, each `parcel-auditor` agent has two chat spans with token counts and one `checkParcel` tool span in between. Each trace uses its own trace ID as its conversation ID. Compare the calls, envelopes and results under `runs/examples/background/php-openai/<scenario>/`.

## Gaps

There are no expected failures. [The instrumentation](instrument.php) starts and finishes the CLI transaction and wraps the agent, model calls and tool. The [ledger](sentry-manual.yaml) separates the app's own spans from the [missing PHP client integration](../../../docs/system/drafts/php-openai-tracing.md).

## Gotchas

Plain PHP does not load a dotenv file here. The checker sets the environment for you. All inputs are synthetic. The hand-written spans include prompts, replies and tool data, so review those fields before adapting this to customer data.

## Last live run

An independent run on 2026-12-15 UTC at [`2662493`](https://github.com/getsentry/sentry-agent-tracing-examples/commit/266249377761922fadba1b5729b36f1112756f7c) with `sentry/sentry` 4.40.0 returned **PASS**. Sentry stored all 15 captured spans. OpenRouter charged $0.000550.

- [run job 1](https://sentry-developer-experience.sentry.io/explore/traces/trace/9ed3d1b1f3da47778c0eaf0f3d09c654/) and [run job 2](https://sentry-developer-experience.sentry.io/explore/traces/trace/bcc0be4f4b394827a8319c384912230c/) (10 spans)
- [tool-failure](https://sentry-developer-experience.sentry.io/explore/traces/trace/60b261fb7f404b6aba8ceeeff34a2965/) (5 spans)
