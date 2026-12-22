# Storefront shopping assistant with the AI SDK and Next.js

[All examples](../../../README.md#choose-an-example) · [How tracing works](#how-tracing-works) · [Run it](#driving-it)

## What it is

A shopper asks for hoodies, then asks about a particular hoodie. The Next.js storefront uses the Vercel AI SDK to look up products and orders in SQLite. Follow each request down to the database query, then see how Sentry groups both turns into one chat.

For a [customer who opts out](../../../docs/system/privacy.md), the app keeps token counts and timing, strips the text and requests zero data retention from OpenRouter. The example uses Next.js 16, `ai@7.1.16`, `@openrouter/ai-sdk-provider@3.1.0` and `@sentry/nextjs@11.29.0`.

[Run it locally](#run-it-locally) with Node.js 24 and pnpm. No API keys required.

### How tracing works

- **Automatic.** Sentry's Next.js SDK traces HTTP requests and SQLite queries. Its [Vercel AI integration](sentry.server.config.ts) traces the shopping agent, model calls and tools.
- **App code.** The [chat route](app/api/chat/route.ts) supplies the chat and function IDs and reports stream failures. The app traces the [simulated payment](lib/payments.ts) and suppresses AI content for zero-retention customers.
- **Delivery.** The server SDK filters spans and errors before sending them. The [browser setup](instrumentation-client.ts) sends browser events through the [Next.js tunnel](next.config.ts).

### Add it to your own app

1. Run the Sentry Next.js wizard, or copy the files it creates: [instrumentation.ts](instrumentation.ts), [sentry.server.config.ts](sentry.server.config.ts), [sentry.edge.config.ts](sentry.edge.config.ts), [instrumentation-client.ts](instrumentation-client.ts), `withSentryConfig` in [next.config.ts](next.config.ts) and [app/global-error.tsx](app/global-error.tsx).
2. In your chat route, call `Sentry.setConversationId(id)` with the chat's ID before `streamText`, and pass `telemetry: { functionId: "<agent name>" }` to `streamText`. Both are in [app/api/chat/route.ts](app/api/chat/route.ts).
3. Pass `onError: ({ error }) => Sentry.captureException(error)` to `streamText`. Without it, a model provider's 5xx reaches no Sentry issue.
4. Decide on content. The AI integration records prompts and replies by default. This app passes `recordInputs` and `recordOutputs` functions to `Sentry.vercelAIIntegration` in [sentry.server.config.ts](sentry.server.config.ts), which turn content off for a zero-retention tenant. Its `beforeSend` and `beforeSendSpan` also remove error text that could quote the customer.
5. If you use `knex`, keep it in `serverExternalPackages` in [next.config.ts](next.config.ts). See [Setup notes](#setup-notes).

The following details belong to this storefront and are optional in your app: the demo user, the browser tunnel, the refund and cart logs, the payment span and the error captures in the route boundary and cart actions. [scripts/scenario.mts](scripts/scenario.mts), [emulate.yaml](emulate.yaml) and [example.yaml](example.yaml) exist only for the checks, so you can skip them.

## Scenarios

[scripts/scenario.mts](scripts/scenario.mts) boots `next start`, sends the chat turns to `POST /api/chat`, and stops the server. Run one scenario from the repository root after [setup](#run-it-locally), which includes the build.

| Scenario | What it plays | Command |
| --- | --- | --- |
| `two-turns` | 3 turns. Chat A asks for hoodies (`searchProducts`), then for `acme-hoodie` (`getProduct`). Chat B asks for account details (`getAccountInfo`). Shows that turns group by chat and that chats stay apart. | `pnpm --dir tools/checker check chat/js-ai-sdk --scenario two-turns` |
| `tool-failure` | 1 turn. Requests a refund for legacy order `1029`. `refundOrder` queries `payments` through Knex, finds no payment record, and throws. | `pnpm --dir tools/checker check chat/js-ai-sdk --scenario tool-failure` |
| `provider-error` | 1 turn. The model endpoint returns HTTP 500. Offline only. | `pnpm --dir tools/checker check chat/js-ai-sdk --scenario provider-error` |
| `provider-error-zdr` | 1 turn. A zero-retention tenant sends a seeded email, and the model endpoint returns HTTP 500 with an error message that quotes it. Offline only. | `pnpm --dir tools/checker check chat/js-ai-sdk --scenario provider-error-zdr` |
| `zdr-tenant` | 1 turn. Sends `x-tenant-id: acme-enterprise-zdr` with a seeded email, `jane.doe@example.com`. | `pnpm --dir tools/checker check chat/js-ai-sdk --scenario zdr-tenant` |
| `regular-tenant` | 1 turn. Sends `x-tenant-id: acme-retail`, a tenant that has not opted out. | `pnpm --dir tools/checker check chat/js-ai-sdk --scenario regular-tenant` |

## Entry points

- `POST /api/chat` is the streaming AI SDK chat endpoint and the `http.server` root. All checker scenarios drive it.
- `GET /`, `GET /product/[handle]`, `GET /search` and `POST /checkout` are the Next.js storefront pages and cart server actions in [components/cart/actions.ts](components/cart/actions.ts), backed by the same Knex SQLite database. No scenario drives them.

## Driving it

### Run it locally

From a fresh clone, run these from the repository root. You need Node.js 24 or later, for the `node:sqlite` module and for running `scripts/scenario.mts` directly, and pnpm. The build and the offline check need no Sentry or model credentials and cost nothing.

```bash
pnpm --dir tools/checker install
pnpm --dir examples/chat/js-ai-sdk install
pnpm --dir examples/chat/js-ai-sdk build
pnpm --dir tools/checker check chat/js-ai-sdk
```

Look for `PASS` in the summary. The results are in `runs/examples/chat/js-ai-sdk/<scenario>/results.json`. If a check fails for a reason you don't expect, run `pnpm --dir tools/checker run doctor chat/js-ai-sdk` first.

### What the trace shows

Each `POST /api/chat` turn gets its own trace with this shape:

```text
http.server POST /api/chat
  invoke_agent shopping-assistant
    gen_ai.generate_content
    gen_ai.execute_tool
      db (sqlite spans from Knex)
```

- `tool-failure` gives an `execute_tool refundOrder` span with error status.
- `provider-error` gives a failed `gen_ai.generate_content` span and an error event from the `streamText` `onError` callback in the same trace.
- `provider-error-zdr` gives the same, but the email reaches neither the error nor the failed span's status message.
- `zdr-tenant` gives `gen_ai.*` spans with `tenant.id: "acme-enterprise-zdr"` and token counts, but no `gen_ai.input.messages`, `gen_ai.output.messages` or `gen_ai.tool.call.*` attributes, and no `jane.doe@example.com` anywhere.
- `regular-tenant` gives the same spans with the prompt and the reply recorded.

In Sentry, open **Insights → AI Agents** for `shopping-assistant`, **Explore → Conversations** for the turns grouped by `gen_ai.conversation.id`, and **Insights → Queries** for `sqlite`.

## Setup notes

- Run `pnpm build` before `pnpm scenario <name>` or the checker. [scripts/scenario.mts](scripts/scenario.mts) boots `next start`, which needs the build.
- `knex` must stay in `serverExternalPackages` in [next.config.ts](next.config.ts). Otherwise Next.js bundling hides `knex` from Sentry's runtime hook, and the queries lose their spans.
- [lib/tenant.ts](lib/tenant.ts) stores its `AsyncLocalStorage` instance on `globalThis.__acmeTenantStorage`. Without that, Turbopack splits the store between `instrumentation` (`sentry.server.config.ts`) and the route handlers (`app/api/chat`).
- Node.js 24.0.0 or later is required, for the `node:sqlite` module and for running `scripts/scenario.mts` as TypeScript.

## Run it for real

To shop and chat in the browser, copy [.env.example](.env.example) to `.env.local` in this folder. Set `OPENROUTER_API_KEY`, and set `SENTRY_DSN` and `NEXT_PUBLIC_SENTRY_DSN` to your project's DSN. `SENTRY_AUTH_TOKEN` is optional. Without it the build skips the source map upload. Then start the dev server from this folder:

```bash
pnpm dev
```

Open the storefront at `http://localhost:3000` and use the assistant.
