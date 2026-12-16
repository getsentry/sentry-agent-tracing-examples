# `classifier/python-typesafe`: Acme Store inbox

## What it is

A FastAPI app that sorts customer emails (`classifier` row, `python` column). A decision model (TypeSafe's Jev, through OpenRouter) decides if an email is for the store and which team answers it. That team's pydantic-ai agent writes the reply, and a second decision scores it. The cell also shows privacy pattern 4: emails, card numbers and phone numbers are masked before they leave the app.

Only a decision API produces Sentry's `gen_ai.decide` span. A classifier built on structured output, such as instructor or pydantic-ai's `output_type`, shows up as an ordinary chat span.

### How tracing works

- **Automatic** — Sentry’s Python SDK traces FastAPI and Pydantic AI. Once enabled, its TypeSafe integration creates the routing and scoring spans.
- **App code** — The [setup](instrument.py) adds `TypeSafeIntegration()` to `sentry_sdk.init`. The [handler](app.py) sets the ticket ID, and [redaction hooks](redact.py) mask personal data in spans, errors and logs.
- **Delivery** — The Python SDK sends the filtered data. The FastAPI shutdown hook flushes the final batch before the server exits.

## Scenarios

`scenario.py` starts the app, sends one email, and stops the app.

- **`route`** (1 turn): a customer was charged twice. Expected: the billing agent answers, and the reply gets a score.
- **`out-of-scope`** (1 turn): someone asks for a banana bread recipe. Expected: no agent runs, and a fixed reply goes out.
- **`provider-error`** (1 turn, emulated only): the decision API returns HTTP 500, with an error message that quotes the customer's email and phone number.
- **`scrub-probe`** (1 turn): the same as `route`, with the app's own masking off, to show that Sentry's servers mask the email, card and phone numbers too.

## Entry points

- `POST /emails` with `{"ticket_id": "...", "body": "..."}`. Every scenario uses it.

## Driving it

1. Install, with [uv](https://docs.astral.sh/uv/) and Python 3.13 or later. No credentials are needed:
   ```bash
   pnpm --dir tools/checker install
   uv --directory examples/classifier/python-typesafe sync --frozen
   ```
2. Run offline, against the checker's fake models:
   ```bash
   pnpm --dir tools/checker check examples/classifier/python-typesafe
   ```
3. Run live, against OpenRouter and the `classifier-python-typesafe` project in `sentry-developer-experience`. It costs less than $0.01. The command fetches the model key and the Sentry credentials itself ([from where](../../../docs/system/checker.md#3-live-mode)):
   ```bash
   pnpm --dir tools/checker live examples/classifier/python-typesafe
   ```

Add `--scenario <name>` to run one. A live run takes a few minutes, and can fail `live-sentry-readback` when Sentry is slow to store spans; run it again.

Each scenario should end with every required check at `pass`, `skipped` or `expected-fail`, and the run with `PASS`. What each trace holds:

- `route`: `http.server /emails` → `decide typesafe/jev-1.13`, then `invoke_agent billing-agent`, then a second `decide`. The card number reads `[card]` in every span. In Sentry, **Explore → Conversations** shows both decisions with their probabilities.
- `out-of-scope`: one `decide` span with ok status, no agent span, no error.
- `provider-error`: the `decide` span has error status, and the error is an issue in the same trace. The email and phone number in its message are masked.
- `scrub-probe`: as `route`. In Sentry the email reads `[email]`, the card `[creditcard]` and the phone number `[phone]`, which are the marks Sentry's servers leave.

## Gaps

- **TypeSafe tracing is opt-in.** We enable `TypeSafeIntegration()` as shown in the [setup guide](https://docs.sentry.io/platforms/python/agent-tracing/typesafe/).
- **Masking is an app policy.** The app filters personal details in spans, error reports and logs. The check searches all three for the original values.
- **No `gen_ai.input.messages`** on the agents' spans (`no-input-messages`, visible). [getsentry/sentry-python#8426](https://github.com/getsentry/sentry-python/issues/8426#issuecomment-7718324642).
- **Sentry's default scrubbers leave phone numbers.** The Sentry project needs its own rule for them (see Gotchas).

## Gotchas

- Masking the spans is not enough: by default Sentry also records the HTTP request body and the local variables in error stack traces, and both hold the customer's email. `instrument.py` turns both off.
- `scrub-probe` needs the Sentry project's **Use Default Scrubbers** setting, which is on for new projects, and one rule under **Security & Privacy → Advanced Data Scrubbing**, which the `classifier-python-typesafe` project has:
  - Method: Replace, with `[phone]`
  - Data type: Regex, `(\+1[ .-]?)?\(?\d{3}\)?[ .-]?\d{3}[ .-]?\d{4}\b`
  - Source: `attributes.'gen_ai.input.messages'.value || attributes.'gen_ai.request.messages'.value`
- Don't name a module `agents.py` (here it is `team.py`). Sentry's OpenAI Agents integration imports it during `init`, which builds your agents too early and loses their spans. [getsentry/sentry-python#8519](https://github.com/getsentry/sentry-python/issues/8519) · [Closed proposal](https://github.com/getsentry/sentry-python/pull/8521), no replacement yet.

## Last live run

- **Date:** 2026-12-11, on commit `6d4847f`
- **SDK:** `sentry-sdk` 3.1.0
- **Result:** `PASS` (3 scenarios; `provider-error` is emulated-only). `live-sentry-readback` passed: Sentry stored every span the app sent.
- **Cost:** $0.0006 on OpenRouter
- **Run by:** the cell's author, then repeated by a reviewer from this README, on commit `4152d15`
- **Traces** (in `sentry-developer-experience/classifier-python-typesafe`):
  - `route`: [f1255c7f](https://sentry-developer-experience.sentry.io/explore/traces/trace/f1255c7f0043458795b1773dc7834d27/) (conversation `ticket-b8b98138`)
  - `out-of-scope`: [f9c71d9e](https://sentry-developer-experience.sentry.io/explore/traces/trace/f9c71d9ebe5c4574b9810760c31de954/) (`ticket-50ef4180`)
  - `scrub-probe`: [2b6831e1](https://sentry-developer-experience.sentry.io/explore/traces/trace/2b6831e1637441058c842d2e8ae8287f/) (`ticket-4a8c6c70`)
