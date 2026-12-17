# Store support chat with Laravel AI

[All examples](../../../README.md#choose-an-example) · [How tracing works](#how-tracing-works) · [Run it](#driving-it)

## What it is

A support rep asks "Find me a hoodie", then "How much is it?" The `SupportAssistant` agent looks up products and orders in SQLite. Laravel AI stores the chat there too, so Sentry can group both questions without the app setting a conversation ID.

One customer, Acme Health, has a [zero-retention contract](../../../docs/system/privacy.md). Their traces keep timing and token counts. The app strips prompts, replies and tool data and asks OpenRouter to discard the content.

[Run it locally](#run-it-locally) with PHP 8.3 (`pdo_sqlite`), Composer, Node.js 24 and pnpm. No API keys required.

### How tracing works

- **Automatic.** Sentry's Laravel integration traces the request, the agent, its model calls and its tools. It reads the conversation ID from Laravel AI's stored chat.
- **App code.** The [configuration](config/sentry.php) turns on AI content and turns off request bodies. [ZeroRetention](app/ZeroRetention.php) strips message and tool content, error text and log bodies for customers who opted out.
- **Delivery.** The PHP SDK sends the filtered transaction, errors and logs to the configured Sentry project.

### Add it to your own app

1. Install `sentry/sentry-laravel` and publish its config as the [Laravel setup docs](https://docs.sentry.io/platforms/php/guides/laravel/) say. [bootstrap/app.php](bootstrap/app.php) has the exception-handler line.
2. Copy the `data_collection` block from [config/sentry.php](config/sentry.php). It turns on prompts and replies, which sentry-laravel 4.x leaves off, and turns off user details, request bodies, query values and stack-trace variables. Setting `data_collection` at all turns those on, and they would carry chat text outside the AI spans.
3. If some customers must keep their text out of Sentry, copy [app/ZeroRetention.php](app/ZeroRetention.php) and register it as `before_send_transaction`, `before_send` and `before_send_log`, as [config/sentry.php](config/sentry.php) does. Change how it decides who opted out.
4. Start each chat with `ConversationStore::storeConversation` and continue it with `->continue($chatId, as: $customer)`, as [routes/api.php](routes/api.php) does. Sentry then reads the conversation ID by itself.

The agent and its tools are in [app/Ai](app/Ai). [scenario.php](scenario.php), [emulate.yaml](emulate.yaml) and [example.yaml](example.yaml) exist only for the checks, so you can skip them.

## Scenarios

[scenario.php](scenario.php) starts the app with a new database, sends the messages, and stops the app. Run one scenario from the repository root after [setup](#run-it-locally).

| Scenario | What it plays | Command |
| --- | --- | --- |
| `two-turns` | 3 turns. Chat A asks for a hoodie, then for its price. Chat B asks about order 1042. | `pnpm --dir tools/checker check chat/laravel-ai --scenario two-turns` |
| `tool-failure` | 1 turn. Asks about order 1029 and for a refund. `RefundOrder` throws, because the sample store has no payment service. | `pnpm --dir tools/checker check chat/laravel-ai --scenario tool-failure` |
| `provider-error` | 1 turn. The model API returns HTTP 500. Offline only. | `pnpm --dir tools/checker check chat/laravel-ai --scenario provider-error` |
| `provider-error-zdr` | 1 turn. A zero-retention customer sends their email, and the model API returns HTTP 500 with an error message that quotes it. Offline only. | `pnpm --dir tools/checker check chat/laravel-ai --scenario provider-error-zdr` |
| `zdr-tenant` | 1 turn. Acme Health, the zero-retention customer, asks for a hoodie and gives an email address. | `pnpm --dir tools/checker check chat/laravel-ai --scenario zdr-tenant` |
| `regular-tenant` | 1 turn. Another customer asks for a hoodie. | `pnpm --dir tools/checker check chat/laravel-ai --scenario regular-tenant` |

## Entry points

Both need `Authorization: Bearer <customer's token>`.

- `POST /chats` starts a chat and returns its `chat_id`.
- `POST /chats/{chat_id}/messages` with `{"message": "..."}`. Every turn uses it.

## Driving it

### Run it locally

From a fresh clone, run these from the repository root. You need PHP 8.3 or later with the `pdo_sqlite` extension, [Composer](https://getcomposer.org/), Node.js 24 or later and pnpm. The offline check uses the checker's fake model, so it needs no credentials and costs nothing.

```bash
pnpm --dir tools/checker install
composer --working-dir=examples/chat/laravel-ai install
pnpm --dir tools/checker check chat/laravel-ai
```

Look for `PASS` in the summary. The results are in `runs/examples/chat/laravel-ai/<scenario>/results.json`. If a check fails for a reason you don't expect, run `pnpm --dir tools/checker run doctor chat/laravel-ai` first.

### What the trace shows

Each message gets its own trace with this shape:

```text
http.server /chats/{chat}/messages
  invoke_agent
    chat
    execute_tool
      db.sql.query
```

- `two-turns` gives one trace per message. The app's other database queries sit outside the tool spans. In Sentry, **Explore → Conversations** shows two conversations, one with two turns.
- In `tool-failure`, follow the `GetOrder` lookup to the refund attempt. The exception from `RefundOrder` appears on the same trace.
- `provider-error` gives a `chat` span with error status, and the error is an issue in the same trace.
- `provider-error-zdr` gives the same, but the error's message and its log say `[removed]`, and the email appears nowhere.
- `zdr-tenant` gives the same spans as `regular-tenant`, with model, tokens and timing, but no text.

Each live scenario also prints the trace IDs of `POST /chats`, which hold no AI spans.

## Setup notes

- `laravel/ai` can start a chat by itself with `continueOrStart()`. If that first message fails, its trace has no conversation ID. That is why the app has `POST /chats`.
- `laravel/ai` does not check who owns a chat it continues. The app does.
- An error event copies the data of the span it happened in, prompt included, and its message can quote the model provider's reply. So `stripContent` is set as `before_send` as well as `before_send_transaction`.
- Setting `data_collection` turns on several other kinds of data, such as request bodies. [config/sentry.php](config/sentry.php) turns them off again.
- [config/ai.php](config/ai.php) turns off `generate_title`, which makes an extra model call for each new chat.

## Run it for real

To chat with the app yourself, copy [.env.example](.env.example) to `.env` in this folder and set `OPENROUTER_API_KEY` and `SENTRY_DSN`. Then create a database and serve the app from this folder, as the scenario driver does:

```bash
export DB_DATABASE="$(mktemp)"
php artisan migrate --force
php -S 127.0.0.1:8000 -t public
```

The migration adds two customers. Use the token `token-retail` for Acme Retail, or `token-health` for Acme Health, the zero-retention customer. Start a chat with `curl -X POST localhost:8000/chats -H 'authorization: Bearer token-retail'`, then send `{"message": "Find me a hoodie."}` to `POST /chats/<chat_id>/messages` with the same header.
