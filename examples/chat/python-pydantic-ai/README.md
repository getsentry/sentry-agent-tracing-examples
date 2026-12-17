# Store support chat with Pydantic AI and FastAPI

A customer asks "Find me a hoodie", then "How much is it?", and a Pydantic AI agent answers from a SQLite store. Sentry shows both questions as one conversation, with each model call, tool call and query in its trace.

To try it, go to [Run it locally](#run-it-locally). You need uv, Python 3.13, Node.js 24 and pnpm. You need no API keys.

## What it is

A FastAPI app with one Pydantic AI agent, `support-assistant`. It looks up products and orders in SQLite and can refund an order. When a customer asks about order 1042, Sentry shows the request, the agent run, the model calls, the `get_order` tool call and the query under it, all in one trace. A follow-up in the same chat lands in the same conversation in Sentry.

The lesson is how little this takes in Python. Sentry needs one `init` call and one line that names the conversation.

### How tracing works

- **Automatic.** Sentry's Python integrations trace the FastAPI request, the Pydantic AI agent, its model calls and its tools. [Initialize Sentry](instrument.py) before you build the agent.
- **App code.** The [chat handler](app.py) passes the same chat ID to Pydantic AI and to Sentry. Follow-up requests then group into one conversation.
- **Delivery.** The Python SDK sends the spans and reports an unhandled provider error on the request's trace.

### Add it to your own app

1. Copy [instrument.py](instrument.py). It calls `sentry_sdk.init` with tracing and logs on. Import it first, as [app.py](app.py) does on its first line, because Sentry patches `Agent.__init__`.
2. Before each agent run, call `sentry_sdk.ai.set_conversation_id(chat_id)` with your own chat ID, as the [chat handler](app.py) does.
3. Keep or change the content setting. `sentry-sdk` 3.x records prompts and replies by default, and this app keeps that default.

The app code that is not Sentry setup is [agent.py](agent.py) and [store.py](store.py). [scenario.py](scenario.py), [emulate.yaml](emulate.yaml) and [example.yaml](example.yaml) exist only for the checks, so you can skip them. Each Sentry line beyond the basic setup carries a `sentry-manual: <id>` comment, and [sentry-manual.yaml](sentry-manual.yaml) says why it is there.

## Scenarios

[scenario.py](scenario.py) starts the app, sends the messages to `POST /chat`, and stops the app. Run one scenario from the repository root after [setup](#run-it-locally).

| Scenario | What it plays | Command |
| --- | --- | --- |
| `two-turns` | 3 turns. Chat A asks for a hoodie, then for its price. Chat B asks about order 1042. | `pnpm --dir tools/checker check chat/python-pydantic-ai --scenario two-turns` |
| `tool-failure` | 1 turn. Asks to refund order 1029, which has no payment, so `refund_order` raises `ToolFailed`. | `pnpm --dir tools/checker check chat/python-pydantic-ai --scenario tool-failure` |
| `provider-error` | 1 turn. The model API returns HTTP 500. Offline only. | `pnpm --dir tools/checker check chat/python-pydantic-ai --scenario provider-error` |

## Entry points

- `POST /chat` with `{"chat_id": "...", "message": "..."}`. Every scenario uses it.

## Driving it

### Run it locally

From a fresh clone, run these from the repository root. You need [uv](https://docs.astral.sh/uv/), Python 3.13 or later, Node.js 24 or later and pnpm. The offline check uses the checker's fake model, so it needs no credentials and costs nothing.

```bash
pnpm --dir tools/checker install
uv --directory examples/chat/python-pydantic-ai sync --frozen
pnpm --dir tools/checker check chat/python-pydantic-ai
```

Each scenario should end with every required check at `pass`, `skipped` or `expected-fail`, and the run with `PASS`. The results are in `runs/examples/chat/python-pydantic-ai/<scenario>/results.json`. If a check fails for a reason you don't expect, run `pnpm --dir tools/checker run doctor chat/python-pydantic-ai` first.

### What the trace shows

Each message gets its own trace with this shape:

```text
http.server /chat
  invoke_agent support-assistant
    chat
    execute_tool
      db
```

- `two-turns` gives three traces. In Sentry, **Explore → Conversations** shows two conversations, one with two turns.
- `tool-failure` gives an `execute_tool refund_order` span with error status.
- `provider-error` gives a `chat` span with error status, and the error is an issue in the same trace.

### Live run (maintainers only)

A live run sends the same scenarios to OpenRouter and the `chat-python-pydantic-ai` project in the `sentry-developer-experience` org. It costs less than $0.01. It needs access to that org and the team's 1Password, and the command fetches the model key and the Sentry credentials itself ([from where](../../../docs/system/checker.md#3-live-mode)).

```bash
pnpm --dir tools/checker live chat/python-pydantic-ai
```

Add `--scenario <name>` to run one. A live run takes a few minutes. It can fail `live-sentry-readback` when Sentry is slow to store spans. Run it again if so.

## Gaps

- **No `gen_ai.input.messages`** (`no-input-messages`, visible). Sentry's integration writes the older `gen_ai.request.messages`. Sentry renames it on arrival, so the transcript still shows. [getsentry/sentry-python#8426](https://github.com/getsentry/sentry-python/issues/8426#issuecomment-7718324642).
- **No `error.type` on a failed tool** (`no-tool-error-type`, visible). [Draft issue](../../../docs/system/drafts/python-tool-error-type.md).
- **The app sets the conversation ID itself** (`conversation-id`, worked around). Pydantic AI has its own conversation ID, which Sentry does not read. [Draft issue](../../../docs/system/drafts/pydantic-ai-conversation-id.md).
- **The system instructions repeat** in the transcript, once per past model call. The [release check](../../../tools/checker/ledger/retests.md) compares the instructions with each model request once a stable SDK includes the [maintainer's fix](https://github.com/getsentry/sentry-python/pull/8535) for [the repeated instructions](https://github.com/getsentry/sentry-python/issues/8520).

## Gotchas

- `import instrument` must come before the module that builds the agent, because Sentry patches `Agent.__init__`.
- Don't name a module `agents.py`. Sentry's OpenAI Agents integration imports it during `init`, which builds your agent too early and loses its spans. See [getsentry/sentry-python#8519](https://github.com/getsentry/sentry-python/issues/8519) and the [closed proposal](https://github.com/getsentry/sentry-python/pull/8521). There is no replacement yet.

## Last live run

`PASS` on 2026-12-11, commit `6d4847f`, with `sentry-sdk` 3.1.0. Both live scenarios passed, and `live-sentry-readback` confirmed that Sentry stored every span the app sent. OpenRouter charged $0.0008.

<details>
<summary>Who ran it and the trace links</summary>

- **Result.** `PASS` for 2 scenarios. `provider-error` runs offline only.
- **Run by.** The cell's author, then a reviewer working from this README on commit `4152d15`.
- **Traces** in `sentry-developer-experience/chat-python-pydantic-ai`:
  - `two-turns`: [4f1ad602](https://sentry-developer-experience.sentry.io/explore/traces/trace/4f1ad602d3d340068c4f4ff26fa52903/), [9eb5ee07](https://sentry-developer-experience.sentry.io/explore/traces/trace/9eb5ee071f5e43a2b558bb64b156ffe4/) (conversation `chat-a-ce800dbf`), [0dc0378b](https://sentry-developer-experience.sentry.io/explore/traces/trace/0dc0378b84de46f8a2be4587c773b869/) (`chat-b-ce800dbf`)
  - `tool-failure`: [a1d0b874](https://sentry-developer-experience.sentry.io/explore/traces/trace/a1d0b87401734ef6b436f32641b3d4a0/) (conversation `chat-refund-997aee96`)

</details>

## Run it for real

To chat with the app yourself, copy [.env.example](.env.example) to `.env` and set `OPENROUTER_API_KEY` and `SENTRY_DSN`. Then start the server from this folder:

```bash
uv run --env-file .env uvicorn app:app
```

Send a message with `curl -X POST localhost:8000/chat -H 'content-type: application/json' -d '{"chat_id": "demo", "message": "Find me a hoodie."}'`. Reuse the same `chat_id` for a follow-up, and both turns appear as one conversation in Sentry.
