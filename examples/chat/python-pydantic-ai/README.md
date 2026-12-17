# Store support chat with Pydantic AI and FastAPI

[All examples](../../../README.md#choose-an-example) · [How tracing works](#how-tracing-works) · [Run it](#driving-it)

## What it is

A shopper asks "Find me a hoodie", then "How much is it?" A Pydantic AI agent in FastAPI searches a SQLite store. The same agent can check and refund orders. Follow each question from the HTTP request to the tool and its database query. One conversation ID connects both traces.

[Run it locally](#run-it-locally) with uv, Python 3.13, Node.js 24 and pnpm. No API keys required.

### How tracing works

- **Automatic.** Sentry's Python integrations trace the FastAPI request, the Pydantic AI agent, its model calls and its tools. [Initialize Sentry](instrument.py) before you build the agent.
- **App code.** The [chat handler](app.py) passes the same chat ID to Pydantic AI and to Sentry. Follow-up requests then group into one conversation.
- **Delivery.** The Python SDK sends the spans and reports an unhandled provider error on the request's trace.

### Add it to your own app

1. Copy [instrument.py](instrument.py). It calls `sentry_sdk.init` with tracing and logs on. Import it first, as [app.py](app.py) does on its first line, because Sentry patches `Agent.__init__`.
2. Before each agent run, call `sentry_sdk.ai.set_conversation_id(chat_id)` with your own chat ID, as the [chat handler](app.py) does.
3. Keep or change the content setting. `sentry-sdk` 3.x records prompts and replies by default, and this app keeps that default.

The app code that is not Sentry setup is [agent.py](agent.py) and [store.py](store.py). [scenario.py](scenario.py), [emulate.yaml](emulate.yaml) and [example.yaml](example.yaml) exist only for the checks, so you can skip them.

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

Look for `PASS` in the summary. The results are in `runs/examples/chat/python-pydantic-ai/<scenario>/results.json`. If a check fails for a reason you don't expect, run `pnpm --dir tools/checker run doctor chat/python-pydantic-ai` first.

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

## Setup notes

- `import instrument` must come before the module that builds the agent, because Sentry patches `Agent.__init__`.
- Create agents after Sentry starts. Give your application module a distinct name such as `team.py`. The OpenAI Agents package uses `agents` as its Python import name.

## Run it for real

To chat with the app yourself, copy [.env.example](.env.example) to `.env` and set `OPENROUTER_API_KEY` and `SENTRY_DSN`. Then start the server from this folder:

```bash
uv run --env-file .env uvicorn app:app
```

Send a message with `curl -X POST localhost:8000/chat -H 'content-type: application/json' -d '{"chat_id": "demo", "message": "Find me a hoodie."}'`. Reuse the same `chat_id` for a follow-up, and both turns appear as one conversation in Sentry.
