# `chat/laravel-ai`: Acme Store support

## What it is

A Laravel app with one `laravel/ai` agent (`chat` row, `laravel` column). A customer's staff ask about products and orders; the agent looks them up in a SQLite database, and `laravel/ai` stores the chats there too. Sentry gets the conversation id from those stored chats, so the app sets none.

It also shows the [privacy pattern](../../../docs/system/privacy.md) `per-customer-opt-out`: one customer, Acme Health, has a zero-retention contract. Their prompts, replies and tool data never reach Sentry, and OpenRouter is asked not to keep them either.

### How tracing works

- **Automatic** — Sentry’s Laravel integration traces the request, agent, model calls and tools. It reads the conversation ID from Laravel AI’s stored chat.
- **App code** — The [configuration](config/sentry.php) enables AI content and disables request bodies. [ZeroRetention](app/ZeroRetention.php) strips message and tool content, error text and log bodies for customers who opted out.
- **Delivery** — The PHP SDK sends the filtered transaction, errors and logs to the configured Sentry project.

## Scenarios

`scenario.php` starts the app, sends the messages, and stops the app. Each run gets a new database.

- **`two-turns`** (3 turns): chat A asks for a hoodie, then for its price; chat B asks about order 1042.
- **`tool-failure`** (1 turn): asks about order 1029 and for a refund. `RefundOrder` throws, because the sample store has no payment service.
- **`provider-error`** (1 turn, emulated only): the model API returns HTTP 500.
- **`provider-error-zdr`** (1 turn, emulated only): a zero-retention customer sends their email, and the model API returns HTTP 500 with an error message that quotes it.
- **`zdr-tenant`** (1 turn): Acme Health, the zero-retention customer, asks for a hoodie and gives an email address.
- **`regular-tenant`** (1 turn): another customer asks for a hoodie.

## Entry points

Both need `Authorization: Bearer <customer's token>`.

- `POST /chats` starts a chat and returns its `chat_id`.
- `POST /chats/{chat_id}/messages` with `{"message": "..."}`. Every turn uses it.

## Driving it

1. Install, with PHP 8.3 or later (with the `pdo_sqlite` extension) and [Composer](https://getcomposer.org/). No credentials are needed:
   ```bash
   pnpm --dir tools/checker install
   composer --working-dir=examples/chat/laravel-ai install
   ```
2. Run offline, against the checker's fake model:
   ```bash
   pnpm --dir tools/checker check examples/chat/laravel-ai
   ```
3. Run live, against OpenRouter and the `chat-laravel-ai` project in `sentry-developer-experience`. It costs less than $0.01. The command fetches the model key and the Sentry credentials itself ([from where](../../../docs/system/checker.md#3-live-mode)):
   ```bash
   pnpm --dir tools/checker live examples/chat/laravel-ai
   ```

Add `--scenario <name>` to run one. A live run may ask you to approve 1Password. It takes a few minutes, and can fail `live-sentry-readback` when Sentry is slow to store spans; run it again.

Each scenario should end with every required check at `pass`, `skipped`, `expected-fail` or `UNEXPECTED-PASS` (`transcript-has-user-message` fails only in `provider-error`), and the run with `PASS`. A `pending` or `advice` check may fail. Each live scenario also prints the trace ids of `POST /chats`, which hold no AI spans. What each AI trace holds:

- `two-turns`: one trace per message, `http.server /chats/{chat}/messages` → `invoke_agent` → `chat` and `execute_tool` → `db.sql.query`. The app's other database queries are outside the tool spans. In Sentry, **Explore → Conversations** shows two conversations, one with two turns.
- `tool-failure`: the `GetOrder` tool has a span; `RefundOrder` has none (see Gaps). Its exception is an issue in the same trace.
- `provider-error`: the `chat` span has error status, and the error is an issue in the same trace.
- `provider-error-zdr`: the same, but the error's message and its log say `[removed]`, and the email appears nowhere.
- `zdr-tenant`: the same spans as `regular-tenant`, with model, tokens and timing, but no text.

## Gaps

- **Prompts and replies are off by default** (`record-content`, worked around) in sentry-laravel 4.x, unlike the other SDKs. [5.0 turns them on](https://github.com/getsentry/sentry-laravel/releases/tag/5.0.0-beta1).
- **No per-request content setting** (`per-customer-opt-out`, worked around): the app has to remove each content attribute itself. [Draft issue](../../../docs/system/drafts/php-per-call-content.md).
- **A failed tool has no span** (`failed-tool-lost`, visible). What the tool did before it failed, such as a query, also loses its place in the trace. [Fix in progress](https://github.com/getsentry/sentry-laravel/pull/1287).
- **A failed model call has no prompt** (`failed-call-no-prompt`, visible). [Proposed fix](https://github.com/getsentry/sentry-laravel/pull/1316).

## Gotchas

- `laravel/ai` can start a chat by itself (`continueOrStart()`), but if that first message fails, its trace has no conversation id. That is why the app has `POST /chats`.
- `laravel/ai` does not check who owns a chat it continues. The app does.
- An error event copies the data of the span it happened in, prompt included, and its message can quote the model provider's reply. So `stripContent` is set as `before_send` as well as `before_send_transaction`.
- Setting `data_collection` turns on several other kinds of data, such as request bodies. `config/sentry.php` turns them off again.
- `config/ai.php` turns off `generate_title`, which makes an extra model call for each new chat.

## Last live run

- **Date:** 2026-12-11, on commit `28a68c1`
- **SDK:** `sentry/sentry-laravel` 4.31.0
- **Result:** `PASS` (4 scenarios; `provider-error` is emulated-only). `live-sentry-readback` passed: Sentry stored every span the app sent.
- **Cost:** $0.0014 on OpenRouter
- **Run by:** the cell's author, then repeated by a reviewer from this README, on commit `026dfe4`; Sentry stored that run's `two-turns` spans too late for the check, and the reviewer found them all later
- **Traces** (in `sentry-developer-experience/chat-laravel-ai`):
  - `two-turns`: [f47f350a](https://sentry-developer-experience.sentry.io/explore/traces/trace/f47f350a8eb9429092f0601ba17f7c0f/), [b2712b7c](https://sentry-developer-experience.sentry.io/explore/traces/trace/b2712b7cb2d34bb78280c727b55ca86a/) (conversation `01a26658-aa0b-79d7-a11b-6f732a93dc77`), [b84b8387](https://sentry-developer-experience.sentry.io/explore/traces/trace/b84b8387d5b246e1b93847de25d2c021/) (`01a26658-b1d5-7522-a8a7-84832cfd9a7e`)
  - `tool-failure`: [1eeeb0c5](https://sentry-developer-experience.sentry.io/explore/traces/trace/1eeeb0c5b0e748d39bce1df2bc07b61b/) (conversation `01a26659-a603-710a-aa00-d41ce5d6fa18`)
  - `zdr-tenant`: [f5e40814](https://sentry-developer-experience.sentry.io/explore/traces/trace/f5e40814cc834b6a983a5f8ee28cdc37/) (conversation `01a2665a-6f87-7ba9-bfe9-b2eea3bb078c`)
  - `regular-tenant`: [52690c0b](https://sentry-developer-experience.sentry.io/explore/traces/trace/52690c0b466b4a22930237140153a983/) (conversation `01a2665a-d8fb-764d-8566-0cfd7194936a`)
