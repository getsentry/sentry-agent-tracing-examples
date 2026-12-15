# Parcel audits with plain PHP

## What it is

A background CLI job uses [openai-php/client](https://github.com/openai-php/client) to check one parcel against a small carrier manifest and recommend a next step. The job runs twice in separate processes to check that the traces survive PHP exiting.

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

On 2026-12-14, the initial working tree passed both scenarios with `sentry/sentry` 4.40.0 and `openai-php/client` 0.22.0. Sentry stored all 15 spans from six model calls. OpenRouter charged $0.000529.

- `run` — [first parcel](https://sentry-developer-experience.sentry.io/explore/traces/trace/c2d2b005dae840d69926271a9e2809db/) and [second parcel](https://sentry-developer-experience.sentry.io/explore/traces/trace/14ae795b442b471d9c0849f2665640c8/)
- `tool-failure` — [missing parcel](https://sentry-developer-experience.sentry.io/explore/traces/trace/8e5b98cc995f48e28a616e61259f5ca2/)
