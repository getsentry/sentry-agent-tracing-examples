# `chat/js-ai-sdk` — Acme Store Shopping Assistant

Migrated from [`storefront-commerce/`](../../../storefront-commerce/).

## What it is

A Next.js 16 storefront with an embedded AI shopping assistant (`chat` row, `js` column, Vercel AI SDK `ai@7.1.3`, `@openrouter/ai-sdk-provider@3.1.0`, `@sentry/nextjs@11.24.0`). A customer chats with the assistant to search products, inspect orders, and request refunds through tools that query SQLite via `knex` (`node:sqlite`). The cell also demonstrates privacy pattern 2 (`per-customer-opt-out`), toggling Sentry span content recording and OpenRouter `provider.zdr` per request tenant.

### How tracing works

- **Automatic** — Sentry’s Next.js SDK traces HTTP requests and SQLite queries. Its [Vercel AI integration](sentry.server.config.ts) traces the shopping agent, model calls and tools.
- **App code** — The [chat route](app/api/chat/route.ts) supplies the chat and function IDs and reports stream failures. The app traces the [simulated payment](lib/payments.ts) and suppresses AI content for zero-retention customers.
- **Delivery** — The server SDK filters spans and errors before sending them. The [browser setup](instrumentation-client.ts) sends browser events through the [Next.js tunnel](next.config.ts).

## Scenarios

- **`two-turns`** (`pnpm scenario two-turns`, 3 turns): Chat A turn 1 (`searchProducts` for hoodies), Chat A turn 2 (`getProduct` for `acme-hoodie`), and Chat B turn 1 (`getAccountInfo`). Proves multi-turn conversation grouping and distinct session isolation.
- **`tool-failure`** (`pnpm scenario tool-failure`, 1 turn): Requests a refund for legacy order `1029`. `refundOrder` queries `payments` via Knex SQLite, finds no payment record, and throws, marking `execute_tool refundOrder` with error status and `error.type`.
- **`provider-error`** (`pnpm scenario provider-error`, 1 turn, `emulated` only): Model endpoint returns HTTP 500; verifies the failed `gen_ai.generate_content` span and `streamText` `onError` error event in the same trace.
- **`provider-error-zdr`** (`pnpm scenario provider-error-zdr`, 1 turn, `emulated` only): A zero-retention tenant sends a seeded email, and the model endpoint returns HTTP 500 with an error message that quotes it. Verifies that the email reaches neither the error nor the failed span's status message.
- **`zdr-tenant`** (`pnpm scenario zdr-tenant`, 1 turn): Sends `x-tenant-id: acme-enterprise-zdr` with a seeded email (`jane.doe@example.com`). Keeps AI spans and token counts while stripping prompt/response content attributes and sending `provider: { zdr: true, data_collection: "deny" }`.
- **`regular-tenant`** (`pnpm scenario regular-tenant`, 1 turn): Sends `x-tenant-id: acme-retail`. Proves prompt/output content is recorded when the tenant has not opted out.

## Entry points

- `POST /api/chat`: streaming AI SDK chat endpoint (`http.server` root). All checker scenarios drive this entry point.
- `GET /`, `GET /product/[handle]`, `GET /search`, `POST /checkout`: Next.js storefront pages and cart server actions (`components/cart/actions.ts`), backed by the same Knex SQLite database.

## Driving it

1. Install and build, with Node.js 24 or later. No Sentry or model credentials are needed to build:
   ```bash
   pnpm --dir tools/checker install
   pnpm --dir examples/chat/js-ai-sdk install
   pnpm --dir examples/chat/js-ai-sdk build
   ```
2. Run offline against emulate via the checker:
   ```bash
   pnpm --dir tools/checker check examples/chat/js-ai-sdk --mode emulated
   ```
3. Run live against OpenRouter and the `storefront-commerce` project in `sentry-developer-experience`. It costs about $0.05. The command fetches the model key and the Sentry credentials itself ([from where](../../../docs/system/checker.md#3-live-mode)):
   ```bash
   pnpm --dir tools/checker live examples/chat/js-ai-sdk
   ```
   Each scenario prints more trace IDs than it has turns: the extra ones are the server's startup (`load instrumentation module`) and the storefront page the scenario script loads first (`GET /`). The `live-sentry-readback` row counts only the AI traces, one per turn.

Expected capture per `POST /api/chat` turn:
- `http.server` root (`POST /api/chat`) -> `gen_ai.invoke_agent` (`invoke_agent shopping-assistant`) -> `gen_ai.generate_content`, `gen_ai.execute_tool` -> `db` (`sqlite` spans from Knex).
- In `tool-failure`: `execute_tool refundOrder` ends with error status and `error.type`.
- In `zdr-tenant`: `gen_ai.*` spans arrive with `tenant.id: "acme-enterprise-zdr"`, token counts, zero `gen_ai.input.messages` / `gen_ai.output.messages` / `gen_ai.tool.call.*` attributes, and zero occurrences of `jane.doe@example.com`.
- In Sentry: open **Insights -> AI Agents** (`shopping-assistant`), **Explore -> Conversations** (grouped by `gen_ai.conversation.id`), and **Insights -> Queries** (`sqlite`).

## Gaps

- **Agent names are missing** (`no-agent-name`). Sentry records `shopping-assistant` in `gen_ai.function_id`. The [function ID change](../../../docs/system/drafts/ai-sdk-agent-name.md) leaves `gen_ai.agent.name` empty on both the agent and its children.
- **`failed-tool-is-error` (`no-tool-error-type`, visible gap):** `@sentry/nextjs` 11.23.0 `captureToolError` sets error status on failed `execute_tool` spans and captures the exception event, but does not set `error.type` on the span (`docs/system/drafts/vercel-ai-tool-error-type.md`). Listed in `example.yaml` under `expected-failures`.
- **`conversation-on-errors` and `conversation-on-logs` (worked around):** `Sentry.setConversationId` stamps `gen_ai.*` spans only; `app/api/chat/route.ts` copies `gen_ai.conversation.id` onto the isolation scope tag and `lib/ai/tools.ts` attaches it to `Sentry.logger.info` (`docs/system/drafts/conversation-id-on-errors-and-logs.md`).
- **`streamtext-on-error` (worked around):** `streamText` resolves rather than throwing when the upstream model returns 5xx, so `app/api/chat/route.ts` wires `onError` to `Sentry.captureException` (`docs/system/drafts/streamtext-provider-error-not-captured.md`).
- **Route errors.** The [Next.js boundary](app/error.tsx) reports errors it handles with `Sentry.captureException`.

## Gotchas

- Run `pnpm build` before `pnpm scenario <name>` or `pnpm --dir tools/checker check examples/chat/js-ai-sdk`; `scripts/scenario.mts` boots `next start`.
- `knex` must stay in `serverExternalPackages` in `next.config.ts` so Next.js bundling does not hide `knex` from Sentry's runtime orchestrion hook.
- `lib/tenant.ts` stores its `AsyncLocalStorage` instance on `globalThis.__acmeTenantStorage` so Next.js Turbopack does not split the store between `instrumentation` (`sentry.server.config.ts`) and route handlers (`app/api/chat`).
- Node.js >= 24.0.0 is required (`node:sqlite` built-in module and native TypeScript execution for `scripts/scenario.mts`).

## Last live run

- **Date:** 2026-12-10, on the dependency bump to `@sentry/nextjs` 11.24.0 (first live run 2026-12-09 on 11.23.0)
- **SDK:** `@sentry/nextjs` 11.24.0, `ai` 7.1.3
- **Result:** `PASS` (4 scenarios; `provider-error` is emulated-only). `live-sentry-readback` passed in every scenario: Sentry stored every captured span of each AI trace.
- **Cost:** $0.050 on OpenRouter
- **Run by:** the cell's author. Then repeated from this README alone by a fresh agent with no other context, as a stand-in for step 10 of [Adding a cell](../../../docs/system/README.md#adding-a-cell): `PASS` (4 scenarios, $0.0496), conversations `chat-a-mxggk90t`, `chat-b-mxggk90t`, `chat-tool-fail-mxggm2j0`, `chat-zdr-mxggndrr`, `chat-reg-mxggofvj`. Its notes on missing steps are folded into "Driving it" above. No human has run it yet.
- **Command:** `SENTRY_AUTH_TOKEN=... OPENROUTER_API_KEY=... SENTRY_DSN=<storefront-commerce DSN> pnpm --dir tools/checker check examples/chat/js-ai-sdk --mode live`
- **Traces** (in `sentry-developer-experience/storefront-commerce`):
  - `two-turns`: [f2b7c559](https://sentry-developer-experience.sentry.io/explore/traces/trace/f2b7c55958bc4e50a4b1e354152ade8d/), [16c448e8](https://sentry-developer-experience.sentry.io/explore/traces/trace/16c448e886274527840d6480667ae355/), [41e57a69](https://sentry-developer-experience.sentry.io/explore/traces/trace/41e57a6914554da8b76e1e2431a3212b/); conversations `chat-a-mxh3bkxe` (2 turns) and `chat-b-mxh3bkxe`
  - `tool-failure`: [5cc6e673](https://sentry-developer-experience.sentry.io/explore/traces/trace/5cc6e673735c42f280c8a6008844fdd3/); conversation `chat-tool-fail-mxh3depd`
  - `zdr-tenant`: [11a4ecc3](https://sentry-developer-experience.sentry.io/explore/traces/trace/11a4ecc303c6469581d8ccb26a649101/); conversation `chat-zdr-mxh3ehov` shows no title and no first input, because content is off for that tenant
  - `regular-tenant`: [5c4b04ed](https://sentry-developer-experience.sentry.io/explore/traces/trace/5c4b04edebdb4dcdabf72310e7ad4e97/); conversation `chat-reg-mxh3g7rb`
