# `chat/python-pydantic-ai`: Acme Store support

## What it is

A FastAPI app with one pydantic-ai agent (`chat` row, `python` column). A customer asks about products and orders, and the agent looks them up in a SQLite database or refunds an order. Sentry needs one `init` call and one line that names the conversation.

### How tracing works

- **Automatic** — Sentry’s Python integrations trace the FastAPI request, Pydantic AI agent, model calls and tools. [Initialize Sentry](instrument.py) before constructing the agent.
- **App code** — The [chat handler](app.py) passes the same chat ID to Pydantic AI and to Sentry. This keeps follow-up requests together in one conversation.
- **Delivery** — The Python SDK sends the spans and reports an unhandled provider error on the request’s trace.

## Scenarios

`scenario.py` starts the app, sends the messages, and stops the app.

- **`two-turns`** (3 turns): chat A asks for a hoodie, then for its price; chat B asks about order 1042.
- **`tool-failure`** (1 turn): asks to refund order 1029, which has no payment, so `refund_order` raises `ToolFailed`.
- **`provider-error`** (1 turn, emulated only): the model API returns HTTP 500.

## Entry points

- `POST /chat` with `{"chat_id": "...", "message": "..."}`. Every scenario uses it.

## Driving it

1. Install, with [uv](https://docs.astral.sh/uv/) and Python 3.13 or later. No credentials are needed:
   ```bash
   pnpm --dir tools/checker install
   uv --directory examples/chat/python-pydantic-ai sync --frozen
   ```
2. Run offline, against the checker's fake model:
   ```bash
   pnpm --dir tools/checker check examples/chat/python-pydantic-ai
   ```
3. Run live, against OpenRouter and the `chat-python-pydantic-ai` project in `sentry-developer-experience`. It costs less than $0.01. The command fetches the model key and the Sentry credentials itself ([from where](../../../docs/system/checker.md#3-live-mode)):
   ```bash
   pnpm --dir tools/checker live examples/chat/python-pydantic-ai
   ```

Add `--scenario <name>` to run one. A live run takes a few minutes, and can fail `live-sentry-readback` when Sentry is slow to store spans; run it again.

Each scenario should end with every required check at `pass`, `skipped` or `expected-fail`, and the run with `PASS`. What each trace holds:

- `two-turns`: one trace per message, `http.server /chat` → `invoke_agent support-assistant` → `chat` and `execute_tool` → `db`. In Sentry, **Explore → Conversations** shows two conversations, one with two turns.
- `tool-failure`: the `execute_tool refund_order` span has error status.
- `provider-error`: the `chat` span has error status, and the error is an issue in the same trace.

## Gaps

- **No `gen_ai.input.messages`** (`no-input-messages`, visible): Sentry's integration writes the older `gen_ai.request.messages`. Sentry renames it on arrival, so the transcript still shows. [getsentry/sentry-python#8426](https://github.com/getsentry/sentry-python/issues/8426#issuecomment-7718324642).
- **No `error.type` on a failed tool** (`no-tool-error-type`, visible). [Draft issue](../../../docs/system/drafts/python-tool-error-type.md).
- **The conversation id is set by hand** (`conversation-id`, worked around): pydantic-ai has its own conversation id, which Sentry does not read. [Draft issue](../../../docs/system/drafts/pydantic-ai-conversation-id.md).
- **The system instructions repeat** in the transcript, once per past model call. The [release check](../../../tools/checker/ledger/retests.md) compares the instructions with each model request once a stable SDK includes the [maintainer’s fix](https://github.com/getsentry/sentry-python/pull/8535) for [the repeated instructions](https://github.com/getsentry/sentry-python/issues/8520).

## Gotchas

- `import instrument` must come before the module that builds the agent: Sentry patches `Agent.__init__`.
- Don't name a module `agents.py`. Sentry's OpenAI Agents integration imports it during `init`, which builds your agent too early and loses its spans. [getsentry/sentry-python#8519](https://github.com/getsentry/sentry-python/issues/8519) · [Closed proposal](https://github.com/getsentry/sentry-python/pull/8521), no replacement yet.

## Last live run

- **Date:** 2026-12-11, on commit `6d4847f`
- **SDK:** `sentry-sdk` 3.1.0
- **Result:** `PASS` (2 scenarios; `provider-error` is emulated-only). `live-sentry-readback` passed: Sentry stored every span the app sent.
- **Cost:** $0.0008 on OpenRouter
- **Run by:** the cell's author, then repeated by a reviewer from this README, on commit `4152d15`
- **Traces** (in `sentry-developer-experience/chat-python-pydantic-ai`):
  - `two-turns`: [4f1ad602](https://sentry-developer-experience.sentry.io/explore/traces/trace/4f1ad602d3d340068c4f4ff26fa52903/), [9eb5ee07](https://sentry-developer-experience.sentry.io/explore/traces/trace/9eb5ee071f5e43a2b558bb64b156ffe4/) (conversation `chat-a-ce800dbf`), [0dc0378b](https://sentry-developer-experience.sentry.io/explore/traces/trace/0dc0378b84de46f8a2be4587c773b869/) (`chat-b-ce800dbf`)
  - `tool-failure`: [a1d0b874](https://sentry-developer-experience.sentry.io/explore/traces/trace/a1d0b87401734ef6b436f32641b3d4a0/) (conversation `chat-refund-997aee96`)
