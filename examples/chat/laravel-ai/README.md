# Store support chat with Laravel AI

A customer's support staff ask "Find me a hoodie", then "How much is it?", and a `laravel/ai` agent answers from a SQLite store. Sentry groups the turns into one conversation with no conversation code in the app, and keeps a zero-retention customer's text out of Sentry.

To try it, go to [Run it locally](#run-it-locally). You need PHP 8.3 with `pdo_sqlite`, Composer, Node.js 24 and pnpm. You need no API keys.

## What it is

A Laravel app with one `laravel/ai` agent, `SupportAssistant`. A customer's staff ask about products and orders, and the agent looks them up in SQLite. `laravel/ai` stores the chats there too. Sentry reads the conversation ID from those stored chats, so the app sets none.

It also shows the [privacy pattern](../../../docs/system/privacy.md) `per-customer-opt-out`. One customer, Acme Health, has a zero-retention contract. Their prompts, replies and tool data never reach Sentry, and OpenRouter is asked not to keep them either. Their traces still show the model, the token counts and the timing.

### How tracing works

- **Automatic.** Sentry's Laravel integration traces the request, the agent, its model calls and its tools. It reads the conversation ID from Laravel AI's stored chat.
- **App code.** The [configuration](config/sentry.php) turns on AI content and turns off request bodies. [ZeroRetention](app/ZeroRetention.php) strips message and tool content, error text and log bodies for customers who opted out.
- **Delivery.** The PHP SDK sends the filtered transaction, errors and logs to the configured Sentry project.

### Add it to your own app

1. Install `sentry/sentry-laravel` and publish its config as the [Laravel setup docs](https://docs.sentry.io/platforms/php/guides/laravel/) say. [bootstrap/app.php](bootstrap/app.php) has the exception-handler line.
2. Copy the `data_collection` block from [config/sentry.php](config/sentry.php). It turns on prompts and replies, which sentry-laravel 4.x leaves off, and turns off user details, request bodies, query values and stack-trace variables. Setting `data_collection` at all turns those on, and they would carry chat text outside the AI spans.
3. If some customers must keep their text out of Sentry, copy [app/ZeroRetention.php](app/ZeroRetention.php) and register it as `before_send_transaction`, `before_send` and `before_send_log`, as [config/sentry.php](config/sentry.php) does. Change how it decides who opted out.
4. Start each chat with `ConversationStore::storeConversation` and continue it with `->continue($chatId, as: $customer)`, as [routes/api.php](routes/api.php) does. Sentry then reads the conversation ID by itself.

The agent and its tools are in [app/Ai](app/Ai). [scenario.php](scenario.php), [emulate.yaml](emulate.yaml) and [example.yaml](example.yaml) exist only for the checks, so you can skip them. Each Sentry line beyond the basic setup carries a `sentry-manual: <id>` comment, and [sentry-manual.yaml](sentry-manual.yaml) says why it is there.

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

Each scenario should end with every required check at `pass`, `skipped`, `expected-fail` or `UNEXPECTED-PASS`, and the run with `PASS`. `transcript-has-user-message` fails only in `provider-error`. A `pending` or `advice` check may fail. The results are in `runs/examples/chat/laravel-ai/<scenario>/results.json`. If a check fails for a reason you don't expect, run `pnpm --dir tools/checker run doctor chat/laravel-ai` first.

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
- `tool-failure` gives a span for the `GetOrder` tool and none for `RefundOrder`. See [Gaps](#gaps). Its exception is an issue in the same trace.
- `provider-error` gives a `chat` span with error status, and the error is an issue in the same trace.
- `provider-error-zdr` gives the same, but the error's message and its log say `[removed]`, and the email appears nowhere.
- `zdr-tenant` gives the same spans as `regular-tenant`, with model, tokens and timing, but no text.

Each live scenario also prints the trace IDs of `POST /chats`, which hold no AI spans.

### Live run (maintainers only)

A live run sends the same scenarios to OpenRouter and the `chat-laravel-ai` project in the `sentry-developer-experience` org. It costs less than $0.01. It needs access to that org and the team's 1Password, and the command fetches the model key and the Sentry credentials itself ([from where](../../../docs/system/checker.md#3-live-mode)).

```bash
pnpm --dir tools/checker live chat/laravel-ai
```

Add `--scenario <name>` to run one. A live run may ask you to approve 1Password. It takes a few minutes. It can fail `live-sentry-readback` when Sentry is slow to store spans. Run it again if so.

## Gaps

- **Prompts and replies are off by default** (`record-content`, worked around) in sentry-laravel 4.x, unlike the other SDKs. [5.0 turns them on](https://github.com/getsentry/sentry-laravel/releases/tag/5.0.0-beta1).
- **No per-request content setting** (`per-customer-opt-out`, worked around). The app has to remove each content attribute itself. [Draft issue](../../../docs/system/drafts/php-per-call-content.md).
- **A failed tool has no span** (`failed-tool-lost`, visible). What the tool did before it failed, such as a query, also loses its place in the trace. [Fix in progress](https://github.com/getsentry/sentry-laravel/pull/1287).
- **A failed model call has no prompt** (`failed-call-no-prompt`, visible). [Proposed fix](https://github.com/getsentry/sentry-laravel/pull/1316).

The ledger also lists `no-raw-content`, the app's choice to turn off the extra data that `data_collection` turns on.

## Gotchas

- `laravel/ai` can start a chat by itself with `continueOrStart()`. If that first message fails, its trace has no conversation ID. That is why the app has `POST /chats`.
- `laravel/ai` does not check who owns a chat it continues. The app does.
- An error event copies the data of the span it happened in, prompt included, and its message can quote the model provider's reply. So `stripContent` is set as `before_send` as well as `before_send_transaction`.
- Setting `data_collection` turns on several other kinds of data, such as request bodies. [config/sentry.php](config/sentry.php) turns them off again.
- [config/ai.php](config/ai.php) turns off `generate_title`, which makes an extra model call for each new chat.

## Last live run

`PASS` on 2026-12-11, commit `28a68c1`, with `sentry/sentry-laravel` 4.31.0. All 4 live scenarios passed, and `live-sentry-readback` confirmed that Sentry stored every span the app sent. OpenRouter charged $0.0014.

<details>
<summary>Who ran it and the trace links</summary>

- **Result.** `PASS` for 4 scenarios. `provider-error` and `provider-error-zdr` run offline only.
- **Run by.** The cell's author, then a reviewer working from this README on commit `026dfe4`. Sentry stored that run's `two-turns` spans too late for the check, and the reviewer found them all later.
- **Traces** in `sentry-developer-experience/chat-laravel-ai`:
  - `two-turns`: [f47f350a](https://sentry-developer-experience.sentry.io/explore/traces/trace/f47f350a8eb9429092f0601ba17f7c0f/), [b2712b7c](https://sentry-developer-experience.sentry.io/explore/traces/trace/b2712b7cb2d34bb78280c727b55ca86a/) (conversation `01a26658-aa0b-79d7-a11b-6f732a93dc77`), [b84b8387](https://sentry-developer-experience.sentry.io/explore/traces/trace/b84b8387d5b246e1b93847de25d2c021/) (`01a26658-b1d5-7522-a8a7-84832cfd9a7e`)
  - `tool-failure`: [1eeeb0c5](https://sentry-developer-experience.sentry.io/explore/traces/trace/1eeeb0c5b0e748d39bce1df2bc07b61b/) (conversation `01a26659-a603-710a-aa00-d41ce5d6fa18`)
  - `zdr-tenant`: [f5e40814](https://sentry-developer-experience.sentry.io/explore/traces/trace/f5e40814cc834b6a983a5f8ee28cdc37/) (conversation `01a2665a-6f87-7ba9-bfe9-b2eea3bb078c`)
  - `regular-tenant`: [52690c0b](https://sentry-developer-experience.sentry.io/explore/traces/trace/52690c0b466b4a22930237140153a983/) (conversation `01a2665a-d8fb-764d-8566-0cfd7194936a`)

</details>

## Run it for real

To chat with the app yourself, copy [.env.example](.env.example) to `.env` in this folder and set `OPENROUTER_API_KEY` and `SENTRY_DSN`. Then create a database and serve the app from this folder, as the scenario driver does:

```bash
export DB_DATABASE="$(mktemp)"
php artisan migrate --force
php -S 127.0.0.1:8000 -t public
```

The migration adds two customers. Use the token `token-retail` for Acme Retail, or `token-health` for Acme Health, the zero-retention customer. Start a chat with `curl -X POST localhost:8000/chats -H 'authorization: Bearer token-retail'`, then send `{"message": "Find me a hoodie."}` to `POST /chats/<chat_id>/messages` with the same header.
