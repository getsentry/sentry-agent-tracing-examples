# `multi-agent/python-openai-agents`: Acme Travel desk

## What it is

A FastAPI app with three agents on the OpenAI Agents SDK (`multi-agent` row, `python` column). A planner hands a trip to the flight agent, which hands it on to the hotel agent. The cell also shows privacy pattern 6: users who opted out send no traces, and everyone else is identified by a hash.

### How tracing works

- **Automatic** — Sentry’s Python integrations trace the FastAPI request, the planner’s handoffs, each agent’s model calls and its tools.
- **App code** — The [app](app.py) sets the trip ID as the conversation ID and identifies the traveler by a hash. The [privacy settings](instrument.py) skip traces and drop errors and logs for opted-out travelers.
- **Delivery** — The Python SDK sends the remaining telemetry. The FastAPI shutdown hook flushes the final batch.

## Scenarios

`scenario.py` starts the app, sends one message, and stops the app.

- **`delegate`** (1 turn): plan a flight and a hotel. Expected: all three agents run, and the hotel agent answers.
- **`tool-failure`** (1 turn): cancel booking `BK-404`, which does not exist, so the flight agent's `cancel_booking` raises `KeyError`.
- **`opted-out`** (1 turn): the same message as `delegate`, from a user who opted out.
- **`opted-out-error`** (1 turn, emulated only): the same user, but the model API returns HTTP 500, so the app answers 500.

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

Add `--scenario <name>` to run one. A live run takes a few minutes, and can fail `live-sentry-readback` when Sentry is slow to store spans; run it again.

Each scenario should end with every required check at `pass`, `skipped` or `expected-fail`, and the run with `PASS`. What each trace holds:

- `delegate`: `http.server /trips` → `invoke_agent trip-planner`, then `flight-agent`, then `hotel-agent`, side by side. `subagent-nested` is skipped for that reason: a handoff ends one agent before the next starts. Every span's `user.id` is a 64-character hash.
- `tool-failure`: the `execute_tool cancel_booking` span has error status.
- `opted-out`: nothing at all. The app answers as usual.
- `opted-out-error`: nothing at all, not even the error.

## Gaps

- **Explicit user IDs can still reach events.** With `user_info: False`, Python SDK 3.1.0 omitted the ID from spans, logs and metrics but retained it on a message event. The app hashes IDs before calling `set_user`, drops opted-out events and logs, and sets the hash on allowed spans (`user-on-spans`). [SDK discussion](https://github.com/getsentry/sentry-python/discussions/8526).
- **No `gen_ai.input.messages`** (`no-input-messages`, visible). [getsentry/sentry-python#8426](https://github.com/getsentry/sentry-python/issues/8426#issuecomment-7718324642).
- **No `error.type` on a failed tool** (`no-tool-error-type`, visible). [Draft issue](../../../docs/system/drafts/python-tool-error-type.md).

## Gotchas

- `tracing_disabled=True` in `travel_desk.py` turns off the OpenAI Agents SDK's own tracing, which uploads to OpenAI. Sentry's tracing does not need it.
- `ignore_spans` matches a span's name as it starts, before FastAPI gives it the route name. So the health check is matched by its `url.path` attribute.
- `traces_sampler` stops an opted-out user's traces, not their errors or logs, so `before_send` and `before_send_log` drop those. The error's local variables would also carry the whole prompt, so they are off for everyone.

## Last live run

- **Date:** 2026-12-11, on commit `6d4847f`
- **SDK:** `sentry-sdk` 3.1.0
- **Result:** `PASS` (3 scenarios). `live-sentry-readback` passed: Sentry stored every span the app sent.
- **Cost:** $0.0021 on OpenRouter
- **Run by:** the cell's author, then repeated by a reviewer from this README, on commit `4152d15`
- **Traces** (in `sentry-developer-experience/multi-agent-python-openai-agents`):
  - `delegate`: [78ad8b2b](https://sentry-developer-experience.sentry.io/explore/traces/trace/78ad8b2ba35d4c70aef5a5fb5b16913a/) (conversation `trip-b2172006`)
  - `tool-failure`: [97e7e4f2](https://sentry-developer-experience.sentry.io/explore/traces/trace/97e7e4f2caa64435844c9935b0217405/) (`trip-c83e7b9d`)
