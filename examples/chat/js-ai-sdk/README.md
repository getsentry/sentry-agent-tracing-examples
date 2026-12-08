# `chat/js-ai-sdk` — Acme Store Shopping Assistant

Migrated from [`storefront-commerce/`](../../../storefront-commerce/).

## What it is

A Next.js 16 storefront with an embedded AI shopping assistant (`chat` row, `js` column, Vercel AI SDK `ai@7.1.1`, `@openrouter/ai-sdk-provider@3.1.0`, `@sentry/nextjs@11.23.0`). A customer chats with the assistant to search products, inspect orders, and request refunds while real SQLite queries via `knex` (`node:sqlite`) run inside tools and emit automatic `db` spans alongside `gen_ai.*` spans. The cell also demonstrates privacy pattern 2 (`per-customer-opt-out`), toggling Sentry span content recording and OpenRouter `provider.zdr` per request tenant.

## Scenarios

- **`two-turns`** (`pnpm scenario two-turns`, 3 turns): Chat A turn 1 (`searchProducts` for hoodies), Chat A turn 2 (`getProduct` for `acme-hoodie`), and Chat B turn 1 (`getAccountInfo`). Proves multi-turn conversation grouping and distinct session isolation.
- **`tool-failure`** (`pnpm scenario tool-failure`, 1 turn): Requests a refund for legacy order `1029`. `refundOrder` queries `payments` via Knex SQLite, finds no payment record, and throws, marking `execute_tool refundOrder` with error status and `error.type`.
- **`provider-error`** (`pnpm scenario provider-error`, 1 turn, `emulated` only): Model endpoint returns HTTP 500; verifies the failed `gen_ai.generate_content` span and `streamText` `onError` error event in the same trace.
- **`zdr-tenant`** (`pnpm scenario zdr-tenant`, 1 turn): Sends `x-tenant-id: acme-enterprise-zdr` with a seeded email (`jane.doe@example.com`). Keeps AI spans and token counts while stripping prompt/response content attributes and sending `provider: { zdr: true, data_collection: "deny" }`.
- **`regular-tenant`** (`pnpm scenario regular-tenant`, 1 turn): Sends `x-tenant-id: acme-retail`. Proves prompt/output content is recorded when the tenant has not opted out.

## Entry points

- `POST /api/chat`: streaming AI SDK chat endpoint (`http.server` root). All checker scenarios drive this entry point.
- `GET /`, `GET /product/[handle]`, `GET /search`, `POST /checkout`: Next.js storefront pages and cart server actions (`components/cart/actions.ts`), backed by the same Knex SQLite database.

## Driving it

1. Install and build:
   ```bash
   pnpm --dir examples/chat/js-ai-sdk install
   pnpm --dir examples/chat/js-ai-sdk build
   ```
2. Run offline against emulate via the checker:
   ```bash
   pnpm --dir tools/checker check examples/chat/js-ai-sdk --mode emulated
   ```
3. Run live against OpenRouter and the `storefront-commerce` project in `sentry-developer-experience` (`OPENROUTER_API_KEY` and `SENTRY_DSN` required):
   ```bash
   pnpm --dir tools/checker check examples/chat/js-ai-sdk --mode live
   ```

Expected capture per `POST /api/chat` turn:
- `http.server` root (`POST /api/chat`) -> `gen_ai.invoke_agent` (`invoke_agent shopping-assistant`) -> `gen_ai.generate_content`, `gen_ai.execute_tool` -> `db` (`sqlite` spans from Knex).
- In `tool-failure`: `execute_tool refundOrder` ends with error status and `error.type`.
- In `zdr-tenant`: `gen_ai.*` spans arrive with `tenant.id: "acme-enterprise-zdr"`, token counts, zero `gen_ai.input.messages` / `gen_ai.output.messages` / `gen_ai.tool.call.*` attributes, and zero occurrences of `jane.doe@example.com`.
- In Sentry: open **Insights -> AI Agents** (`shopping-assistant`), **Explore -> Conversations** (grouped by `gen_ai.conversation.id`), and **Insights -> Queries** (`sqlite`).

## Gaps

- **`agents-named` and `agent-name-on-children` (`no-agent-name`, visible gap):** `@sentry/nextjs` 11.23.0 populates `gen_ai.function_id` from AI SDK `telemetry.functionId` (`shopping-assistant`) and does not populate `gen_ai.agent.name` (`getsentry/sentry-javascript#20041` closed as not planned; draft [`docs/system/drafts/ai-sdk-agent-name.md`](../../../docs/system/drafts/ai-sdk-agent-name.md)). Listed in `example.yaml` under `expected-failures`.
- **`failed-tool-is-error` (`no-tool-error-type`, visible gap):** `@sentry/nextjs` 11.23.0 `captureToolError` sets error status on failed `execute_tool` spans and captures the exception event, but does not set `error.type` on the span (`docs/system/drafts/vercel-ai-tool-error-type.md`). Listed in `example.yaml` under `expected-failures`.
- **`conversation-on-errors` and `conversation-on-logs` (worked around):** `Sentry.setConversationId` stamps `gen_ai.*` spans only; `app/api/chat/route.ts` copies `gen_ai.conversation.id` onto the isolation scope tag and `lib/ai/tools.ts` attaches it to `Sentry.logger.info` (`docs/system/drafts/conversation-id-on-errors-and-logs.md`).
- **`streamtext-on-error` (worked around):** `streamText` resolves rather than throwing when the upstream model returns 5xx, so `app/api/chat/route.ts` wires `onError` to `Sentry.captureException` (`docs/system/drafts/streamtext-provider-error-not-captured.md`).
- **`route-error-boundary` (worked around):** Next.js `app/error.tsx` intercepts React errors before global handlers (`docs/system/drafts/nextjs-error-boundary-capture.md`).

## Gotchas

- Run `pnpm build` before `pnpm scenario <name>` or `pnpm --dir tools/checker check examples/chat/js-ai-sdk`; `scripts/scenario.mts` boots `next start`.
- `knex` must stay in `serverExternalPackages` in `next.config.ts` so Next.js bundling does not hide `knex` from Sentry's runtime orchestrion hook.
- `lib/tenant.ts` stores its `AsyncLocalStorage` instance on `globalThis.__acmeTenantStorage` so Next.js Turbopack does not split the store between `instrumentation` (`sentry.server.config.ts`) and route handlers (`app/api/chat`).
- Node.js >= 24.0.0 is required (`node:sqlite` built-in module and native TypeScript execution for `scripts/scenario.mts`).

## Last live run

- **Status:** Pending live proof (`OPENROUTER_API_KEY` and `SENTRY_DSN` for `storefront-commerce` in `sentry-developer-experience` are not present in this environment).
- **Command to verify:** `pnpm --dir tools/checker check examples/chat/js-ai-sdk --mode live`
