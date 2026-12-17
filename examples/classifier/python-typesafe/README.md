# Email triage with TypeSafe and Pydantic AI

A customer emails "I was charged twice for order 1042", and the app picks the billing team, writes a reply and scores it. Sentry shows each decision with its probabilities, and masks the customer's email, card and phone numbers before they leave the app.

To try it, go to [Run it locally](#run-it-locally). You need uv, Python 3.13, Node.js 24 and pnpm. You need no API keys.

## What it is

A FastAPI inbox. A decision model, TypeSafe's Jev through OpenRouter, decides whether an email is for the store and which team answers it. That team's Pydantic AI agent writes the reply, and a second decision scores it. An email about banana bread stops after the first decision and gets a fixed reply. In Sentry, each decision is a `decide` span with its choices and probabilities.

The lesson is that only a decision API produces Sentry's `gen_ai.decide` span. A classifier built on structured output, such as instructor or Pydantic AI's `output_type`, shows up as an ordinary chat span.

The app also shows [privacy pattern](../../../docs/system/privacy.md) 4, `pii-redaction`. Emails, card numbers and phone numbers are masked in spans, error reports and logs before they leave the app.

### How tracing works

- **Automatic.** Sentry's Python SDK traces FastAPI and Pydantic AI. Once you turn it on, its TypeSafe integration creates the routing and scoring spans.
- **App code.** The [setup](instrument.py) adds `TypeSafeIntegration()` to `sentry_sdk.init`. The [handler](app.py) sets the ticket ID as the conversation ID, and [redaction hooks](redact.py) mask personal data in spans, errors and logs.
- **Delivery.** The Python SDK sends the filtered data. The FastAPI shutdown hook flushes the final batch before the server exits.

### Add it to your own app

1. Copy [instrument.py](instrument.py) and import it first, as [app.py](app.py) does. Beyond the basic setup it does three things:
   - adds `TypeSafeIntegration()`, which is off by default
   - sets `data_collection={"http_bodies": [], "stack_frame_variables": False}`, so request bodies and stack-trace variables can't carry the customer's email
   - registers the masking hooks from [redact.py](redact.py) as `before_send_span`, `before_send` and `before_send_log`
2. Call `sentry_sdk.ai.set_conversation_id(ticket_id)` in your handler, as [app.py](app.py) does.
3. Call `sentry_sdk.flush()` when the server shuts down. The `lifespan` hook in [app.py](app.py) does this.

`sentry-sdk` 3.x records prompts and replies by default, and this app keeps that default. The masking hooks are what keep personal data out. The decision code is in [triage.py](triage.py) and the team agents are in [team.py](team.py). [scenario.py](scenario.py), [emulate.yaml](emulate.yaml) and [example.yaml](example.yaml) exist only for the checks, so you can skip them. Each Sentry line beyond the basic setup carries a `sentry-manual: <id>` comment, and [sentry-manual.yaml](sentry-manual.yaml) says why it is there.

## Scenarios

[scenario.py](scenario.py) starts the app, sends one email to `POST /emails`, and stops the app. Run one scenario from the repository root after [setup](#run-it-locally).

| Scenario | What it plays | Command |
| --- | --- | --- |
| `route` | A customer was charged twice. The billing agent answers, and the reply gets a score. | `pnpm --dir tools/checker check classifier/python-typesafe --scenario route` |
| `out-of-scope` | Someone asks for a banana bread recipe. No agent runs, and a fixed reply goes out. | `pnpm --dir tools/checker check classifier/python-typesafe --scenario out-of-scope` |
| `provider-error` | The decision API returns HTTP 500, with an error message that quotes the customer's email and phone number. Offline only. | `pnpm --dir tools/checker check classifier/python-typesafe --scenario provider-error` |
| `scrub-probe` | The same email as `route`, with the app's own masking off, to show that Sentry's servers mask the email, card and phone numbers too. | `pnpm --dir tools/checker check classifier/python-typesafe --scenario scrub-probe` |

Each scenario plays one turn.

## Entry points

- `POST /emails` with `{"ticket_id": "...", "body": "..."}`. Every scenario uses it.

## Driving it

### Run it locally

From a fresh clone, run these from the repository root. You need [uv](https://docs.astral.sh/uv/), Python 3.13 or later, Node.js 24 or later and pnpm. The offline check uses the checker's fake models, so it needs no credentials and costs nothing.

```bash
pnpm --dir tools/checker install
uv --directory examples/classifier/python-typesafe sync --frozen
pnpm --dir tools/checker check classifier/python-typesafe
```

Each scenario should end with every required check at `pass`, `skipped` or `expected-fail`, and the run with `PASS`. The results are in `runs/examples/classifier/python-typesafe/<scenario>/results.json`. If a check fails for a reason you don't expect, run `pnpm --dir tools/checker run doctor classifier/python-typesafe` first.

### What the trace shows

```text
http.server /emails
  decide typesafe/jev-1.13
  invoke_agent billing-agent
  decide typesafe/jev-1.13
```

- `route` gives the full shape above. The card number reads `[card]` in every span. In Sentry, **Explore → Conversations** shows both decisions with their probabilities.
- `out-of-scope` gives one `decide` span with ok status, no agent span and no error.
- `provider-error` gives a `decide` span with error status, and the error is an issue in the same trace. The email and phone number in its message are masked.
- `scrub-probe` gives the same shape as `route`. In Sentry the email reads `[email]`, the card `[creditcard]` and the phone number `[phone]`. Those are the marks Sentry's servers leave.

### Live run (maintainers only)

A live run sends the same scenarios to OpenRouter and the `classifier-python-typesafe` project in the `sentry-developer-experience` org. It costs less than $0.01. It needs access to that org and the team's 1Password, and the command fetches the model key and the Sentry credentials itself ([from where](../../../docs/system/checker.md#3-live-mode)).

```bash
pnpm --dir tools/checker live classifier/python-typesafe
```

Add `--scenario <name>` to run one. A live run takes a few minutes. It can fail `live-sentry-readback` when Sentry is slow to store spans. Run it again if so. `scrub-probe` depends on the project's scrubbing settings in [Gotchas](#gotchas).

## Gaps

- **TypeSafe tracing is opt-in** (`typesafe-integration`). The app turns on `TypeSafeIntegration()` as the [setup guide](https://docs.sentry.io/platforms/python/agent-tracing/typesafe/) shows.
- **Masking is an app policy** (`pii-redaction`). The app filters personal details in spans, error reports and logs. The check searches all three for the original values.
- **No `gen_ai.input.messages`** on the agents' spans (`no-input-messages`, visible). [getsentry/sentry-python#8426](https://github.com/getsentry/sentry-python/issues/8426#issuecomment-7718324642).
- **Sentry's default scrubbers leave phone numbers.** The Sentry project needs its own rule for them. See [Gotchas](#gotchas).

## Gotchas

- Masking the spans is not enough. By default Sentry also records the HTTP request body and the local variables in error stack traces, and both hold the customer's email. [instrument.py](instrument.py) turns both off.
- `scrub-probe` needs the Sentry project's **Use Default Scrubbers** setting, which is on for new projects. It also needs one rule under **Security & Privacy → Advanced Data Scrubbing**, which the `classifier-python-typesafe` project has:
  - Method: Replace, with `[phone]`
  - Data type: Regex, `(\+1[ .-]?)?\(?\d{3}\)?[ .-]?\d{3}[ .-]?\d{4}\b`
  - Source: `attributes.'gen_ai.input.messages'.value || attributes.'gen_ai.request.messages'.value`
- Don't name a module `agents.py`. This app uses `team.py`. Sentry's OpenAI Agents integration imports `agents` during `init`, which builds your agents too early and loses their spans. See [getsentry/sentry-python#8519](https://github.com/getsentry/sentry-python/issues/8519) and the [closed proposal](https://github.com/getsentry/sentry-python/pull/8521). There is no replacement yet.

## Last live run

`PASS` on 2026-12-11, commit `6d4847f`, with `sentry-sdk` 3.1.0. All 3 live scenarios passed, and `live-sentry-readback` confirmed that Sentry stored every span the app sent. OpenRouter charged $0.0006.

<details>
<summary>Who ran it and the trace links</summary>

- **Result.** `PASS` for 3 scenarios. `provider-error` runs offline only.
- **Run by.** The cell's author, then a reviewer working from this README on commit `4152d15`.
- **Traces** in `sentry-developer-experience/classifier-python-typesafe`:
  - `route`: [f1255c7f](https://sentry-developer-experience.sentry.io/explore/traces/trace/f1255c7f0043458795b1773dc7834d27/) (conversation `ticket-b8b98138`)
  - `out-of-scope`: [f9c71d9e](https://sentry-developer-experience.sentry.io/explore/traces/trace/f9c71d9ebe5c4574b9810760c31de954/) (`ticket-50ef4180`)
  - `scrub-probe`: [2b6831e1](https://sentry-developer-experience.sentry.io/explore/traces/trace/2b6831e1637441058c842d2e8ae8287f/) (`ticket-4a8c6c70`)

</details>

## Run it for real

To send your own emails, copy [.env.example](.env.example) to `.env` and set `OPENROUTER_API_KEY` and `SENTRY_DSN`. The same key pays for the decisions and the agents. Then start the server from this folder:

```bash
uv run --env-file .env uvicorn app:app
```

Send an email with `curl -X POST localhost:8000/emails -H 'content-type: application/json' -d '{"ticket_id": "demo-1", "body": "I was charged twice for order 1042."}'`.
