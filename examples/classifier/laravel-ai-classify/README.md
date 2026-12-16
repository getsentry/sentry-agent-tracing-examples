# `classifier/laravel-ai-classify`: Acme Store inbox

## What it is

A Laravel app that sorts customer emails (`classifier` row, `laravel` column), with `laravel/ai`. `Classification` asks a decision model (TypeSafe's Jev, through OpenRouter) if an email is for the store and which team answers it. That team's agent writes the reply, and a second classification scores it. A decision API is used because it is what gives a decision span; a classifier built on structured output shows up as an ordinary chat span.

### How tracing works

- **Automatic** — Sentry’s Laravel integration traces routing, the selected agent’s model call and scoring. This SDK version labels classifications `gen_ai.evaluate`.
- **App code** — The [route](routes/api.php) uses the ticket ID as the conversation ID. The [configuration](config/sentry.php) enables AI inputs and outputs while excluding raw HTTP bodies.
- **Delivery** — The PHP SDK sends the spans with the request transaction. Laravel’s exception handler reports a failed request to Sentry.

## Scenarios

`scenario.php` starts the app, sends one email, and stops the app.

- **`route`** (1 turn): a customer was charged twice. Expected: the billing agent looks up the order and answers, and the reply gets a score.
- **`out-of-scope`** (1 turn): someone asks for a banana bread recipe. Expected: no agent runs, and a fixed reply goes out.
- **`provider-error`** (1 turn, emulated only): the decision API returns HTTP 500.

## Entry points

- `POST /emails` with `{"ticket_id": "...", "body": "..."}`. Every scenario uses it.

## Driving it

1. Install, with PHP 8.3 or later and [Composer](https://getcomposer.org/). No credentials are needed:
   ```bash
   pnpm --dir tools/checker install
   composer --working-dir=examples/classifier/laravel-ai-classify install
   ```
2. Run offline, against the checker's fake model:
   ```bash
   pnpm --dir tools/checker check examples/classifier/laravel-ai-classify
   ```
3. Run live, against OpenRouter and the `classifier-laravel-ai-classify` project in `sentry-developer-experience`. It costs less than $0.01. The command fetches the model key and the Sentry credentials itself ([from where](../../../docs/system/checker.md#3-live-mode)):
   ```bash
   pnpm --dir tools/checker live examples/classifier/laravel-ai-classify
   ```

Add `--scenario <name>` to run one. A live run may ask you to approve 1Password. It takes a few minutes, and can fail `live-sentry-readback` when Sentry is slow to store spans; run it again.

Each scenario should end with every required check at `pass`, `skipped` or `expected-fail`, and the run with `PASS`. A `pending` or `advice` check may fail. What each AI trace holds:

- `route`: `http.server /emails` → `evaluate typesafe/jev-1.13`, then `invoke_agent`, then a second `evaluate`. They share one conversation id.
- `out-of-scope`: one `evaluate` span with ok status, no agent span, no error.
- `provider-error`: the `evaluate` span has error status, and the error is an issue in the same trace.

## Gaps

- **Decisions use a deprecated name** (`deprecated-evaluate`, visible): `gen_ai.evaluate` instead of `gen_ai.decide`. [Proposed fix](https://github.com/getsentry/sentry-laravel/pull/1317).
- **Prompts and replies are off by default** (`record-content`, worked around) in sentry-laravel 4.x, unlike the other SDKs. [5.0 turns them on](https://github.com/getsentry/sentry-laravel/releases/tag/5.0.0-beta1).

## Gotchas

- Setting `data_collection` also turns on request and response bodies, query values, stack-trace variables and user details. `config/sentry.php` turns the bodies off again and leaves the rest.
- Use the `typesafe` driver with its `url` set to OpenRouter's. The `openrouter` driver can also classify, but it calls another OpenRouter address, outside `MODEL_BASE_URL`, so the checker cannot see it.

## Last live run

- **Date:** 2026-12-11, on commit `026dfe4`
- **SDK:** `sentry/sentry-laravel` 4.31.0
- **Result:** `PASS` (2 scenarios; `provider-error` is emulated-only). `live-sentry-readback` passed: Sentry stored every span the app sent.
- **Cost:** $0.0003 on OpenRouter
- **Run by:** the cell's author, then repeated by a reviewer from this README, on commit `026dfe4`
- **Traces** (in `sentry-developer-experience/classifier-laravel-ai-classify`):
  - `route`: [9db6e678](https://sentry-developer-experience.sentry.io/explore/traces/trace/9db6e6785d71496caa6a963a5a907303/) (conversation `ticket-c2e33706`)
  - `out-of-scope`: [6f2ea863](https://sentry-developer-experience.sentry.io/explore/traces/trace/6f2ea86368dd407bb44a3f9da8281c73/) (conversation `ticket-1c88e683`)
