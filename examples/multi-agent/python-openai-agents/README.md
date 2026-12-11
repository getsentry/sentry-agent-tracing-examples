# `multi-agent/python-openai-agents`: Acme Travel desk

## What it is

A FastAPI app with three agents on the OpenAI Agents SDK (`multi-agent` row, `python` column). A planner hands a trip to the flight agent, which hands it on to the hotel agent. The cell also shows privacy pattern 6: users who opted out send no traces, and everyone else is identified by a hash.

## Scenarios

Run one with `uv run python scenario.py <name>`. It starts the app, sends one message, and stops the app.

- **`delegate`** (1 turn): plan a flight and a hotel. Expected: all three agents run, and the hotel agent answers.
- **`tool-failure`** (1 turn): cancel booking `BK-404`, which does not exist, so the flight agent's `cancel_booking` raises `KeyError`.
- **`opted-out`** (1 turn): the same message as `delegate`, from a user who opted out.

## Entry points

- `POST /trips` with `{"trip_id": "...", "message": "..."}` and an `Authorization: Bearer <token>` header. Every scenario uses it. The tokens are in `users.py`.

## Driving it

1. Install, with [uv](https://docs.astral.sh/uv/) and Python 3.13 or later. No credentials are needed:
   ```bash
   pnpm --dir tools/checker install
   uv --directory examples/multi-agent/python-openai-agents sync --frozen
   ```
2. Run offline, against the checker's fake model:
   ```bash
   pnpm --dir tools/checker check examples/multi-agent/python-openai-agents
   ```
3. Run live, against OpenRouter and the `multi-agent-python-openai-agents` project in `sentry-developer-experience`. It costs less than $0.01. The command fetches the model key and the Sentry credentials itself ([from where](../../../docs/system/checker.md#3-live-mode)):
   ```bash
   pnpm --dir tools/checker live examples/multi-agent/python-openai-agents
   ```

Each scenario should end with every required check at `pass`, `skipped` or `expected-fail`, and the run with `PASS`. What each trace holds:

- `delegate`: `http.server /trips` → `invoke_agent trip-planner`, then `flight-agent`, then `hotel-agent`, side by side. `subagent-nested` is skipped for that reason: a handoff ends one agent before the next starts. Every span's `user.id` is a 64-character hash.
- `tool-failure`: the `execute_tool cancel_booking` span has error status.
- `opted-out`: nothing at all. The app answers as usual.

## Gaps

- **`user_info: False` drops the app's own user from spans** (`user-on-spans`, worked around). [Draft issue](../../../docs/system/drafts/python-user-info-drops-set-user.md).
- **No `gen_ai.input.messages`** (`no-input-messages`, visible). [Draft issue](../../../docs/system/drafts/python-deprecated-ai-attributes.md).
- **No `error.type` on a failed tool** (`no-tool-error-type`, visible). [Draft issue](../../../docs/system/drafts/python-tool-error-type.md).

## Gotchas

- `tracing_disabled=True` in `travel_desk.py` turns off the OpenAI Agents SDK's own tracing, which uploads to OpenAI. Sentry's tracing does not need it.
- `ignore_spans` matches a span's name as it starts, before FastAPI gives it the route name. So the health check is matched by its `url.path` attribute.
- `traces_sampler` stops an opted-out user's traces, not their errors.

## Last live run

LIVE_RECORD
