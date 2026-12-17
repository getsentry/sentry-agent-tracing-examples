# Book a trip with OpenAI Agents handoffs

[All examples](../../../README.md#choose-an-example) · [How tracing works](#how-tracing-works) · [Known gaps](#gaps)

## What it is

A traveler asks "Plan a trip to Lisbon: I need a flight and a hotel." A FastAPI app runs three agents on the OpenAI Agents SDK. The trip planner hands the request to the flight agent, which finds a flight and hands it on to the hotel agent. The hotel agent sends the final answer. In Sentry, you see one trace and one conversation, with the three agents one after another.

The example also shows a privacy setup. Travelers who opted out send nothing to Sentry, not even errors. Everyone else is identified only by a SHA-256 hash of their user ID.

[Run it locally](#driving-it) with Python 3.13 or later, [uv](https://docs.astral.sh/uv/), Node 24 or later and pnpm. No accounts or keys required.

### Handoffs and delegation

- **Handoff.** Here, each agent passes the whole conversation to the next one and stops. The planner's span ends before the flight agent starts, so `invoke_agent trip-planner`, `flight-agent` and `hotel-agent` sit side by side under the request. The last agent answers.
- **Delegation in one process.** In the [Mastra example](../js-mastra/README.md), the planner calls helpers as tools and keeps control, so the helpers nest inside its tool spans.
- **Delegation across processes.** In the [Vercel Board example](../js-board/README.md), helpers run as separate processes and the app carries the trace context through task labels.

### How tracing works

- **Automatic.** The Sentry Python SDK traces the FastAPI request, each handoff, each agent's model calls and its tools. `sentry-sdk` 3.x records prompts and replies by default.
- **App code.** The [request handler](app.py) sets the trip ID as the conversation ID and sets the user to a hash of their ID. [`instrument.py`](instrument.py) drops traces, errors and logs for travelers who opted out. It also turns off IP addresses and local variables in error reports, and ignores the health check.
- **Delivery.** The SDK sends the remaining data. The FastAPI shutdown hook in [`app.py`](app.py) calls `sentry_sdk.flush()` so the last batch of logs is sent.

To copy this into your app, start with these pieces.

1. `import instrument` as the first line of your app, as in [`app.py`](app.py).
2. `sentry_sdk.ai.set_conversation_id` in the request handler.
3. `tracing_disabled=True` in the `RunConfig`, as in [`travel_desk.py`](travel_desk.py), if you do not want the OpenAI Agents SDK to upload its own traces to OpenAI. Sentry does not need them.
4. The opt-out and hashing code, only if you need it. `traces_sampler` stops traces only. `before_send` and `before_send_log` drop the errors and logs, which can quote what the user asked.

[`users.py`](users.py) stands in for a user database. [`scenario.py`](scenario.py) and [`emulate.yaml`](emulate.yaml) exist only for the checks.

## Scenarios

| Scenario | What it plays | Run one offline from the repo root |
| --- | --- | --- |
| `delegate` | Plan a flight and a hotel. All three agents run, and the hotel agent answers. | `pnpm --dir tools/checker check multi-agent/python-openai-agents --scenario delegate` |
| `tool-failure` | Cancel booking `BK-404`, which does not exist. The flight agent's `cancel_booking` raises `KeyError`. | `pnpm --dir tools/checker check multi-agent/python-openai-agents --scenario tool-failure` |
| `opted-out` | The `delegate` message, from a traveler who opted out. | `pnpm --dir tools/checker check multi-agent/python-openai-agents --scenario opted-out` |
| `opted-out-error` | The same traveler, but the model API returns HTTP 500, so the app answers 500. Offline only. | `pnpm --dir tools/checker check multi-agent/python-openai-agents --scenario opted-out-error` |

Each scenario is one turn. [`scenario.py`](scenario.py) starts the app, sends one message and stops the app.

## Entry points

- `POST /trips` with `{"trip_id": "...", "message": "..."}` and an `Authorization: Bearer <token>` header. Every scenario uses it. The tokens are in [`users.py`](users.py). `token-ada` is a traveler who allows tracing and `token-grace` is one who opted out. The app also serves `GET /healthz`.

## Driving it

From a fresh clone, run these from the repo root. The offline check uses scripted model replies and a local stand-in for Sentry, so it needs no keys.

```sh
pnpm --dir tools/checker install --frozen-lockfile
uv --directory examples/multi-agent/python-openai-agents sync --frozen
pnpm --dir tools/checker check multi-agent/python-openai-agents
```

Each scenario should end with every required check at `pass`, `skipped` or `expected-fail`, and the run with `PASS`. The checker writes what it captured under `runs/examples/multi-agent/python-openai-agents/<scenario>/`.

What each trace holds:

- `delegate` has `http.server /trips` at the top. Under it, `invoke_agent trip-planner`, then `flight-agent`, then `hotel-agent` sit side by side. The `subagent-nested` check is skipped because a handoff ends one agent before the next starts. Every span's `user.id` is a 64-character hash.
- `tool-failure` has an `execute_tool cancel_booking` span with error status.
- `opted-out` sends nothing at all. The app answers as usual.
- `opted-out-error` sends nothing at all, not even the error.

<details>
<summary>Live check, for maintainers</summary>

The live check calls OpenRouter and sends to the `multi-agent-python-openai-agents` project in the `sentry-developer-experience` org. It costs less than $0.01. It reads the OpenRouter key from the team's 1Password and the Sentry credentials from a logged-in `sentry` CLI, as described in [live mode](../../../docs/system/checker.md#3-live-mode).

```sh
pnpm --dir tools/checker live multi-agent/python-openai-agents --max-cost 0.03
```

Add `--scenario <name>` to run one. A live run takes a few minutes. It can fail `live-sentry-readback` when Sentry is slow to store spans. Run it again.

</details>

## Gaps

These are recorded in the [manual instrumentation ledger](sentry-manual.yaml).

- **Explicit user IDs can still reach events** (`user-on-spans`). With `user_info` off, Python SDK 3.1.0 left the ID out of spans, logs and metrics but kept it on a message event. The app hashes IDs before it calls `set_user`, drops opted-out events and logs, and sets the hash on allowed spans. [SDK discussion](https://github.com/getsentry/sentry-python/discussions/8526).
- **No `gen_ai.input.messages`** (`no-input-messages`, visible). [getsentry/sentry-python#8426](https://github.com/getsentry/sentry-python/issues/8426#issuecomment-7718324642).
- **No `error.type` on a failed tool** (`no-tool-error-type`, visible). [Draft issue](../../../docs/system/drafts/python-tool-error-type.md).
- The flush on shutdown works around an SDK bug (`flush-on-exit`). The opt-out, hashing, IP, local variable and conversation settings are app choices (`drop-opted-out`, `hashed-user`, `no-raw-user`, `no-frame-variables`, `conversation-id`).

## Gotchas

- `ignore_spans` matches a span's name as it starts, before FastAPI gives it the route name. So the health check is matched by its `url.path` attribute.
- Error reports would carry the whole prompt in local variables, so `stack_frame_variables` is off for everyone.
- Only warning-level logs and above go to Sentry, because uvicorn's info-level access log holds each client's IP address.

## Last live run

- **Date.** 2026-12-11, on commit `6d4847f`
- **SDK.** `sentry-sdk` 3.1.0
- **Result.** `PASS` (3 scenarios). `live-sentry-readback` passed, so Sentry stored every span the app sent.
- **Cost.** $0.0021 on OpenRouter
- **Run by.** The example's author, then repeated by a reviewer from this README, on commit `4152d15`
- **Traces** in `sentry-developer-experience/multi-agent-python-openai-agents`:
  - `delegate` trace [78ad8b2b](https://sentry-developer-experience.sentry.io/explore/traces/trace/78ad8b2ba35d4c70aef5a5fb5b16913a/) (conversation `trip-b2172006`)
  - `tool-failure` trace [97e7e4f2](https://sentry-developer-experience.sentry.io/explore/traces/trace/97e7e4f2caa64435844c9935b0217405/) (conversation `trip-c83e7b9d`)

## Run it for real

Set `SENTRY_DSN` and `OPENROUTER_API_KEY` in your shell. These commands use paid model calls and send traces to your Sentry project. Start in the repository root.

```sh
cd examples/multi-agent/python-openai-agents
uv sync --frozen
uv run python scenario.py delegate
```

To send your own message, start the app with `uv run uvicorn app:app --port 8000`. Then post to it from another terminal.

```sh
curl -s localhost:8000/trips -H 'content-type: application/json' -H 'Authorization: Bearer token-ada' \
	-d '{"trip_id": "trip-1", "message": "Plan a trip to Lisbon: I need a flight and a hotel."}'
```

[`.env.example`](.env.example) lists every variable, including the optional `OPENROUTER_MODEL`.
