# Audit parcels in a plain PHP job with openai-php

[All examples](../../../README.md#choose-an-example) · [How tracing works](#how-tracing-works) · [Known gaps](#gaps)

## What it is

A background command runs `php parcel.php P1042`. It asks a model, through [openai-php/client](https://github.com/openai-php/client), to check the parcel against a small carrier manifest with a `checkParcel` tool and recommend a next step. Each command is a separate PHP process with its own trace. In Sentry, each audit shows an agent span with two model calls and one tool call between them.

Plain PHP has no AI integration and starts no transaction for a command. This example writes every span in the 93 lines of [`instrument.php`](instrument.php), which you can copy.

[Run it locally](#driving-it) with PHP 8.3 or later, Composer, Node 24 and pnpm. No accounts or keys required.

### How tracing works

- **Automatic.** Nothing. The OpenAI PHP client makes the model requests, and `sentry/sentry` has no integration for it.
- **App code.** [`parcel.php`](parcel.php) wraps the job in `runJob` and each model call and the lookup in `aiSpan`. Both helpers live in [`instrument.php`](instrument.php). They start an `audit-parcel` transaction, create the `parcel-auditor` agent span, and record messages, token counts and failures. The trace ID is the conversation ID.
- **Delivery.** The SDK sends the transaction with its child spans when `runJob` finishes it, before PHP exits.

To copy this into your app, take [`instrument.php`](instrument.php) and call `runJob` around your job, then `aiSpan` around each model request and each tool call, as [`parcel.php`](parcel.php) does. The helpers always record prompts, replies, tool arguments and tool results. Review those fields before you use this with customer data, and remove the ones you do not want sent.

[`scenario.php`](scenario.php) and [`emulate.yaml`](emulate.yaml) exist only for the checks.

## Scenarios

| Scenario | What it plays | Run one offline from the repo root |
| --- | --- | --- |
| `run` | Two commands, one per parcel. P1042 was delivered and P1093 is delayed. | `pnpm --dir tools/checker check background/php-openai --scenario run` |
| `tool-failure` | P9999 is missing. The lookup throws and the agent still reports it. | `pnpm --dir tools/checker check background/php-openai --scenario tool-failure` |

## Entry points

[The CLI](parcel.php) takes one parcel ID, for example `php parcel.php P1042` from this folder. [The scenario driver](scenario.php) runs the CLI once per parcel and checks each report. Running the CLI on its own needs `OPENROUTER_API_KEY` and, to send traces, `SENTRY_DSN`. See [Run it for real](#run-it-for-real).

## Driving it

From a fresh clone, run these from the repo root. The offline check uses scripted model replies and Sentry Local, a local stand-in for Sentry, so it needs no keys.

```sh
composer install --working-dir=examples/background/php-openai
pnpm --dir tools/checker install --frozen-lockfile
pnpm --dir tools/checker check background/php-openai
```

Look for `PASS`. The checker writes the recorded calls, envelopes and results under `runs/examples/background/php-openai/<scenario>/`.

What each trace holds:

- `run` has two traces with different trace and conversation IDs. Under `audit-parcel`, each `parcel-auditor` agent span has two chat spans with token counts and one `checkParcel` tool span between them.
- `tool-failure` has a `checkParcel` span with error status and `error.type=OutOfBoundsException`. The second chat span still runs and reports the parcel as not found.

<details>
<summary>Live check, for maintainers</summary>

The live check calls OpenRouter and sends to the `background-php-openai` project. It reads the OpenRouter key from the team's 1Password and the Sentry credentials from a logged-in `sentry` CLI, as described in [live mode](../../../docs/system/checker.md#3-live-mode). Add `--scenario run` or `--scenario tool-failure` to run one.

```sh
pnpm --dir tools/checker live background/php-openai --max-cost 0.03
```

Look for `PASS` and open the printed traces in Sentry.

</details>

## Gaps

There are no expected failures. The [manual instrumentation ledger](sentry-manual.yaml) lists every span this example writes by hand.

- `sentry/sentry` 4.40.0 has no integration for openai-php/client 0.22.0, so the app records each model call itself (`model-spans`). [Draft issue](../../../docs/system/drafts/php-openai-tracing.md).
- The transaction, agent span, tool span and conversation ID are app code that any plain PHP job would need (`cli-root`, `agent-span`, `tool-spans`, `conversation-id`).

## Gotchas

- Plain PHP does not load a dotenv file. Export the variables yourself, or let the checker set them.
- All inputs are synthetic.

## Last live run

An independent run on 2026-12-15 UTC at [`2662493`](https://github.com/getsentry/sentry-agent-tracing-examples/commit/266249377761922fadba1b5729b36f1112756f7c) with `sentry/sentry` 4.40.0 returned **PASS**. Sentry stored all 15 captured spans. OpenRouter charged $0.000550.

- [run job 1](https://sentry-developer-experience.sentry.io/explore/traces/trace/9ed3d1b1f3da47778c0eaf0f3d09c654/) and [run job 2](https://sentry-developer-experience.sentry.io/explore/traces/trace/bcc0be4f4b394827a8319c384912230c/) (10 spans)
- [tool-failure](https://sentry-developer-experience.sentry.io/explore/traces/trace/60b261fb7f404b6aba8ceeeff34a2965/) (5 spans)

## Run it for real

Set `SENTRY_DSN` and `OPENROUTER_API_KEY` in your shell. These commands use paid model calls and send traces to your Sentry project. Start in the repository root.

```sh
cd examples/background/php-openai
composer install
php parcel.php P1042
```

The command prints the recommendation and exits. [`.env.example`](.env.example) lists every variable, including the optional `OPENROUTER_MODEL`.
