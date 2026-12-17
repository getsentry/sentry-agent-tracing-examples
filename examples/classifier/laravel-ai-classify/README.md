# Email triage with Laravel AI classification

[All examples](../../../README.md#choose-an-example) · [How tracing works](#how-tracing-works) · [Known gaps](#gaps)

## What it is

A customer emails "I was charged twice for order 1042". Laravel AI's `Classification` routes the email to billing. An agent replies and a second classification scores the answer. A question about banana bread gets a fixed reply after the first decision.

Both classifications use TypeSafe's Jev model through OpenRouter. Look for [`gen_ai.evaluate` in this SDK version](#gaps). A regular model call with structured output would appear as a chat span.

[Run it locally](#run-it-locally) with PHP 8.3, Composer, Node.js 24 and pnpm. No API keys required.

### How tracing works

- **Automatic.** Sentry's Laravel integration traces routing, the selected agent's model call and scoring. This SDK version labels classifications `gen_ai.evaluate`.
- **App code.** The [route](routes/api.php) uses the ticket ID as the conversation ID. The [configuration](config/sentry.php) turns on AI inputs and outputs and leaves out raw HTTP bodies.
- **Delivery.** The PHP SDK sends the spans with the request transaction. Laravel's exception handler reports a failed request to Sentry.

### Add it to your own app

1. Install `sentry/sentry-laravel` and publish its config as the [Laravel setup docs](https://docs.sentry.io/platforms/php/guides/laravel/) say. [bootstrap/app.php](bootstrap/app.php) has the exception-handler line.
2. In `config/sentry.php`, set `'data_collection' => ['gen_ai' => ['inputs' => true, 'outputs' => true], 'http_bodies' => []]`, as [this app's config](config/sentry.php) does. sentry-laravel 4.x records no prompts or replies without it. Setting `data_collection` turns on other data too, which [Gotchas](#gotchas) lists.
3. Call `Integration::setConversationId($ticketId)` before the first classification, as the [route](routes/api.php) does.
4. Use the `typesafe` driver with its `url` set to your model API, as [config/ai.php](config/ai.php) does.

The classification code is in [app/Ai/Triage.php](app/Ai/Triage.php) and the agents are in [app/Ai/Agents](app/Ai/Agents). [scenario.php](scenario.php), [emulate.yaml](emulate.yaml) and [example.yaml](example.yaml) exist only for the checks, so you can skip them. Each Sentry line beyond the basic setup carries a `sentry-manual: <id>` comment, and [sentry-manual.yaml](sentry-manual.yaml) says why it is there.

## Scenarios

[scenario.php](scenario.php) starts the app, sends one email to `POST /emails`, and stops the app. Run one scenario from the repository root after [setup](#run-it-locally).

| Scenario | What it plays | Command |
| --- | --- | --- |
| `route` | A customer was charged twice. The billing agent looks up the order and answers, and the reply gets a score. | `pnpm --dir tools/checker check classifier/laravel-ai-classify --scenario route` |
| `out-of-scope` | Someone asks for a banana bread recipe. No agent runs, and a fixed reply goes out. | `pnpm --dir tools/checker check classifier/laravel-ai-classify --scenario out-of-scope` |
| `provider-error` | The decision API returns HTTP 500. Offline only. | `pnpm --dir tools/checker check classifier/laravel-ai-classify --scenario provider-error` |

Each scenario plays one turn.

## Entry points

- `POST /emails` with `{"ticket_id": "...", "body": "..."}`. Every scenario uses it.

## Driving it

### Run it locally

From a fresh clone, run these from the repository root. You need PHP 8.3 or later, [Composer](https://getcomposer.org/), Node.js 24 or later and pnpm. The offline check uses the checker's fake model, so it needs no credentials and costs nothing.

```bash
pnpm --dir tools/checker install
composer --working-dir=examples/classifier/laravel-ai-classify install
pnpm --dir tools/checker check classifier/laravel-ai-classify
```

Each scenario should end with every required check at `pass`, `skipped` or `expected-fail`, and the run with `PASS`. A `pending` or `advice` check may fail. The results are in `runs/examples/classifier/laravel-ai-classify/<scenario>/results.json`. If a check fails for a reason you don't expect, run `pnpm --dir tools/checker run doctor classifier/laravel-ai-classify` first.

### What the trace shows

```text
http.server /emails
  evaluate typesafe/jev-1.13
  invoke_agent
  evaluate typesafe/jev-1.13
```

- `route` gives the full shape above. All the spans share one conversation ID.
- `out-of-scope` gives one `evaluate` span with ok status, no agent span and no error.
- `provider-error` gives an `evaluate` span with error status, and the error is an issue in the same trace.

<details>
<summary>Paid check with hosted Sentry for maintainers</summary>

The live run skips the simulated provider failures. It sends the other scenarios to OpenRouter and the `classifier-laravel-ai-classify` project in the `sentry-developer-experience` org. It costs less than $0.01. It needs access to that org and the team's 1Password, and the command fetches the model key and the Sentry credentials itself ([from where](../../../docs/system/checker.md#3-live-mode)).

```bash
pnpm --dir tools/checker live classifier/laravel-ai-classify --max-cost 0.03
```

Use `--scenario <name>` to run one scenario. If `live-sentry-readback` fails, open the trace link to check whether Sentry has indexed the spans before paying for another run.

</details>

## Gaps

- **Decisions use a deprecated name** (`deprecated-evaluate`, visible). The spans are `gen_ai.evaluate` instead of `gen_ai.decide`. [Proposed fix](https://github.com/getsentry/sentry-laravel/pull/1317).
- **Prompts and replies are off by default** (`record-content`, worked around) in sentry-laravel 4.x, unlike the other SDKs. [5.0 turns them on](https://github.com/getsentry/sentry-laravel/releases/tag/5.0.0-beta1).

## Gotchas

- Setting `data_collection` also turns on request and response bodies, query values, stack-trace variables and user details. [config/sentry.php](config/sentry.php) turns the bodies off again and leaves the rest.
- Use the `typesafe` driver with its `url` set to OpenRouter's. The `openrouter` driver can also classify, but it calls another OpenRouter address, outside `MODEL_BASE_URL`, so the checker cannot see it.

## Last live run

`PASS` on 2026-12-11, commit `026dfe4`, with `sentry/sentry-laravel` 4.31.0. Both live scenarios passed, and `live-sentry-readback` confirmed that Sentry stored every span the app sent. OpenRouter charged $0.0003.

<details>
<summary>Who ran it and the trace links</summary>

- **Result.** `PASS` for 2 scenarios. `provider-error` runs offline only.
- **Run by.** The cell's author, then a reviewer working from this README on commit `026dfe4`.
- **Traces** in `sentry-developer-experience/classifier-laravel-ai-classify`:
  - `route`: [9db6e678](https://sentry-developer-experience.sentry.io/explore/traces/trace/9db6e6785d71496caa6a963a5a907303/) (conversation `ticket-c2e33706`)
  - `out-of-scope`: [6f2ea863](https://sentry-developer-experience.sentry.io/explore/traces/trace/6f2ea86368dd407bb44a3f9da8281c73/) (conversation `ticket-1c88e683`)

</details>

## Run it for real

To send your own emails, copy [.env.example](.env.example) to `.env` in this folder and set `OPENROUTER_API_KEY` and `SENTRY_DSN`. The same key pays for the classifications and the agents. Then serve the app from this folder with PHP's built-in server, as the scenario driver does:

```bash
php -S 127.0.0.1:8000 -t public
```

Send an email with `curl -X POST localhost:8000/emails -H 'content-type: application/json' -d '{"ticket_id": "demo-1", "body": "I was charged twice for order 1042."}'`.
