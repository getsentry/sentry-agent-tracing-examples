# `classifier/python-typesafe`: Acme Store inbox

## What it is

A FastAPI app that sorts customer emails (`classifier` row, `python` column). A decision model (TypeSafe's Jev, through OpenRouter) decides if an email is for the store and which team answers it. That team's pydantic-ai agent writes the reply, and a second decision scores it. The cell also shows privacy pattern 4: emails, card numbers and phone numbers are masked before they leave the app.

Only a decision API produces Sentry's `gen_ai.decide` span. A classifier built on structured output, such as instructor or pydantic-ai's `output_type`, shows up as an ordinary chat span.

## Scenarios

Run one with `uv run python scenario.py <name>`. It starts the app, sends one email, and stops the app.

- **`route`** (1 turn): a customer was charged twice. Expected: the billing agent answers, and the reply gets a score.
- **`out-of-scope`** (1 turn): someone asks for a banana bread recipe. Expected: no agent runs, and a fixed reply goes out.
- **`provider-error`** (1 turn, emulated only): the decision API returns HTTP 500.
- **`scrub-probe`** (1 turn): the same as `route`, with the app's own masking off, to show that Sentry's servers mask the email and card number too.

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

Each scenario should end with every required check at `pass`, `skipped` or `expected-fail`, and the run with `PASS`. What each trace holds:

- `route`: `http.server /emails` → `decide typesafe/jev-1.13`, then `invoke_agent billing-agent`, then a second `decide`. The card number reads `[card]` in every span. In Sentry, **Explore → Conversations** shows both decisions with their probabilities.
- `out-of-scope`: one `decide` span with ok status, no agent span, no error.
- `provider-error`: the `decide` span has error status, and the error is an issue in the same trace.
- `scrub-probe`: as `route`. In Sentry the email reads `[email]` and the card `[creditcard]`, which are the marks Sentry's servers leave.

## Gaps

- **TypeSafe tracing is opt-in** (`typesafe-integration`, worked around). [Draft issue](../../../docs/system/drafts/python-decision-spans.md).
- **No way to mask AI content** (`pii-redaction`, worked around): the app masks it in `before_send_span`. [Draft issue](../../../docs/system/drafts/ai-content-masking.md).
- **No `gen_ai.input.messages`** on the agents' spans (`no-input-messages`, visible). [Draft issue](../../../docs/system/drafts/python-deprecated-ai-attributes.md).
- **Sentry's default scrubbers leave phone numbers.** `scrub-probe` shows one unmasked in Sentry; only the app's own masking covers it.

## Gotchas

- Masking the spans is not enough: by default Sentry also records the HTTP request body and the local variables in error stack traces, and both hold the customer's email. `instrument.py` turns both off.
- `scrub-probe` needs the Sentry project's **Use Default Scrubbers** setting, which is on for new projects.
- Don't name a module `agents.py` (here it is `team.py`). Sentry's OpenAI Agents integration imports it during `init`, which builds your agents too early and loses their spans. [Draft issue](../../../docs/system/drafts/openai-agents-imports-app-module.md).

## Last live run

LIVE_RECORD
