# Email triage with TypeSafe and Pydantic AI

[All examples](../../../README.md#choose-an-example) · [How tracing works](#how-tracing-works) · [Run it](#driving-it)

## What it is

A customer emails "I was charged twice for order 1042". This FastAPI app uses TypeSafe's Jev model through OpenRouter to route the email to billing. A Pydantic AI agent writes the reply and a second decision scores it. A question about banana bread stops after the first decision.

Both `gen_ai.decide` spans show the choices and their probabilities. Pydantic AI's `output_type` alone would produce a regular chat span. The app [masks email addresses, card numbers and phone numbers](../../../docs/system/privacy.md) in spans, errors and logs before sending them.

[Run it locally](#run-it-locally) with uv, Python 3.13, Node.js 24 and pnpm. No API keys required.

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

`sentry-sdk` 3.x records prompts and replies by default, and this app keeps that default. The masking hooks are what keep personal data out. The decision code is in [triage.py](triage.py) and the team agents are in [team.py](team.py). [scenario.py](scenario.py), [emulate.yaml](emulate.yaml) and [example.yaml](example.yaml) exist only for the checks, so you can skip them.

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

Look for `PASS` in the summary. The results are in `runs/examples/classifier/python-typesafe/<scenario>/results.json`. If a check fails for a reason you don't expect, run `pnpm --dir tools/checker run doctor classifier/python-typesafe` first.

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

## Setup notes

- Masking the spans is not enough. By default Sentry also records the HTTP request body and the local variables in error stack traces, and both hold the customer's email. [instrument.py](instrument.py) turns both off.
- `scrub-probe` needs the Sentry project's **Use Default Scrubbers** setting, which is on for new projects. It also needs one rule under **Security & Privacy → Advanced Data Scrubbing**, which the `classifier-python-typesafe` project has:
  - Method: Replace, with `[phone]`
  - Data type: Regex, `(\+1[ .-]?)?\(?\d{3}\)?[ .-]?\d{3}[ .-]?\d{4}\b`
  - Source: `attributes.'gen_ai.input.messages'.value || attributes.'gen_ai.request.messages'.value`
- Create agents after Sentry starts. Give your application module a distinct name such as `team.py`. The OpenAI Agents package uses `agents` as its Python import name.

## Run it for real

To send your own emails, copy [.env.example](.env.example) to `.env` and set `OPENROUTER_API_KEY` and `SENTRY_DSN`. The same key pays for the decisions and the agents. Then start the server from this folder:

```bash
uv run --env-file .env uvicorn app:app
```

Send an email with `curl -X POST localhost:8000/emails -H 'content-type: application/json' -d '{"ticket_id": "demo-1", "body": "I was charged twice for order 1042."}'`.
