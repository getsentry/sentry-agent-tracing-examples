# Storefront shopping assistant with the AI SDK and Next.js

A shopper asks the store's assistant for hoodies, then for one hoodie's details, and the assistant answers through tools that query SQLite. Sentry shows each turn as a request, an agent run, model calls, tool calls and the queries under them, and groups the turns of one chat into a conversation.

To try it, go to [Run it locally](#run-it-locally). You need Node.js 24 and pnpm, and you build the app once. You need no API keys.

Migrated from [`storefront-commerce/`](../../../storefront-commerce/).

## What it is

A Next.js 16 storefront with an embedded AI shopping assistant, built on the Vercel AI SDK (`ai@7.1.3`, `@openrouter/ai-sdk-provider@3.1.0`) and traced by `@sentry/nextjs@11.24.0`. A customer chats with the assistant to search products, inspect orders and request refunds. The tools query SQLite through `knex` on `node:sqlite`. When a refund fails, the failed tool call shows in the same trace as the answer.

It also shows [privacy pattern](../../../docs/system/privacy.md) 2, `per-customer-opt-out`. Each request carries a tenant. For a zero-retention tenant, Sentry records the AI spans and token counts but no prompt or reply text, and OpenRouter gets `provider.zdr`.

### How tracing works

- **Automatic.** Sentry's Next.js SDK traces HTTP requests and SQLite queries. Its [Vercel AI integration](sentry.server.config.ts) traces the shopping agent, model calls and tools.
- **App code.** The [chat route](app/api/chat/route.ts) supplies the chat and function IDs and reports stream failures. The app traces the [simulated payment](lib/payments.ts) and suppresses AI content for zero-retention customers.
- **Delivery.** The server SDK filters spans and errors before sending them. The [browser setup](instrumentation-client.ts) sends browser events through the [Next.js tunnel](next.config.ts).

### Add it to your own app

1. Run the Sentry Next.js wizard, or copy the files it creates: [instrumentation.ts](instrumentation.ts), [sentry.server.config.ts](sentry.server.config.ts), [sentry.edge.config.ts](sentry.edge.config.ts), [instrumentation-client.ts](instrumentation-client.ts), `withSentryConfig` in [next.config.ts](next.config.ts) and [app/global-error.tsx](app/global-error.tsx).
2. In your chat route, call `Sentry.setConversationId(id)` with the chat's ID before `streamText`, and pass `telemetry: { functionId: "<agent name>" }` to `streamText`. Both are in [app/api/chat/route.ts](app/api/chat/route.ts).
3. Pass `onError: ({ error }) => Sentry.captureException(error)` to `streamText`. Without it, a model provider's 5xx reaches no Sentry issue.
4. Decide on content. The AI integration records prompts and replies by default. This app passes `recordInputs` and `recordOutputs` functions to `Sentry.vercelAIIntegration` in [sentry.server.config.ts](sentry.server.config.ts), which turn content off for a zero-retention tenant. Its `beforeSend` and `beforeSendSpan` also remove error text that could quote the customer.
5. If you use `knex`, keep it in `serverExternalPackages` in [next.config.ts](next.config.ts). See [Gotchas](#gotchas).

The rest of the ledger is optional app code: the demo user, the browser tunnel, the refund and cart logs, the payment span and the error captures in the route boundary and cart actions. [scripts/scenario.mts](scripts/scenario.mts), [emulate.yaml](emulate.yaml) and [example.yaml](example.yaml) exist only for the checks, so you can skip them. Each Sentry line beyond the basic setup carries a `sentry-manual: <id>` comment, and [sentry-manual.yaml](sentry-manual.yaml) says why it is there.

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

Each scenario should end with every required check at `pass`, `skipped` or `expected-fail`, and the run with `PASS`. The results are in `runs/examples/chat/js-ai-sdk/<scenario>/results.json`. If a check fails for a reason you don't expect, run `pnpm --dir tools/checker run doctor chat/js-ai-sdk` first.

### What the trace shows

Each `POST /api/chat` turn gets its own trace with this shape:

```text
http.server POST /api/chat
  invoke_agent shopping-assistant
    gen_ai.generate_content
    gen_ai.execute_tool
      db (sqlite spans from Knex)
```

- `tool-failure` gives an `execute_tool refundOrder` span with error status. `error.type` is missing, as [Gaps](#gaps) explains.
- `provider-error` gives a failed `gen_ai.generate_content` span and an error event from the `streamText` `onError` callback in the same trace.
- `provider-error-zdr` gives the same, but the email reaches neither the error nor the failed span's status message.
- `zdr-tenant` gives `gen_ai.*` spans with `tenant.id: "acme-enterprise-zdr"` and token counts, but no `gen_ai.input.messages`, `gen_ai.output.messages` or `gen_ai.tool.call.*` attributes, and no `jane.doe@example.com` anywhere.
- `regular-tenant` gives the same spans with the prompt and the reply recorded.

In Sentry, open **Insights → AI Agents** for `shopping-assistant`, **Explore → Conversations** for the turns grouped by `gen_ai.conversation.id`, and **Insights → Queries** for `sqlite`.

### Live run (maintainers only)

A live run sends the scenarios to OpenRouter and the `storefront-commerce` project in the `sentry-developer-experience` org. It costs about $0.05. It needs access to that org and the team's 1Password, and the command fetches the model key and the Sentry credentials itself ([from where](../../../docs/system/checker.md#3-live-mode)). Build the app first.

```bash
pnpm --dir tools/checker live chat/js-ai-sdk
```

Each scenario prints more trace IDs than it has turns. The extra ones are the server's startup (`load instrumentation module`) and the storefront page the scenario script loads first (`GET /`). The `live-sentry-readback` check counts only the AI traces, one per turn.

## Gaps

- **Agent names are missing** (`no-agent-name`, visible). Sentry records `shopping-assistant` in `gen_ai.function_id`. The [function ID change](../../../docs/system/drafts/ai-sdk-agent-name.md) leaves `gen_ai.agent.name` empty on both the agent and its children.
- **A failed tool has no `error.type`** (`no-tool-error-type`, visible, check `failed-tool-is-error`). In `@sentry/nextjs` 11.23.0, `captureToolError` sets error status on failed `execute_tool` spans and captures the exception event, but does not set `error.type` on the span. [Draft issue](../../../docs/system/drafts/vercel-ai-tool-error-type.md).
- **Errors and logs lack the conversation ID** (`conversation-on-errors` and `conversation-on-logs`, worked around). `Sentry.setConversationId` stamps `gen_ai.*` spans only. [app/api/chat/route.ts](app/api/chat/route.ts) copies `gen_ai.conversation.id` onto the isolation scope as a tag, and [lib/ai/tools.ts](lib/ai/tools.ts) attaches it to `Sentry.logger.info`. [Draft issue](../../../docs/system/drafts/conversation-id-on-errors-and-logs.md).
- **A provider 5xx is not an issue by itself** (`streamtext-on-error`, worked around). `streamText` resolves rather than throwing when the upstream model returns 5xx, so [app/api/chat/route.ts](app/api/chat/route.ts) wires `onError` to `Sentry.captureException`. [Draft issue](../../../docs/system/drafts/streamtext-provider-error-not-captured.md).
- **Route errors.** The [Next.js boundary](app/error.tsx) reports errors it handles with `Sentry.captureException`.

## Gotchas

- Run `pnpm build` before `pnpm scenario <name>` or the checker. [scripts/scenario.mts](scripts/scenario.mts) boots `next start`, which needs the build.
- `knex` must stay in `serverExternalPackages` in [next.config.ts](next.config.ts). Otherwise Next.js bundling hides `knex` from Sentry's runtime hook, and the queries lose their spans.
- [lib/tenant.ts](lib/tenant.ts) stores its `AsyncLocalStorage` instance on `globalThis.__acmeTenantStorage`. Without that, Turbopack splits the store between `instrumentation` (`sentry.server.config.ts`) and the route handlers (`app/api/chat`).
- Node.js 24.0.0 or later is required, for the `node:sqlite` module and for running `scripts/scenario.mts` as TypeScript.

## Last live run

`PASS` on 2026-12-10, after the dependency bump to `@sentry/nextjs` 11.24.0, with `ai` 7.1.3. All 4 live scenarios passed, and `live-sentry-readback` confirmed that Sentry stored every captured span of each AI trace. OpenRouter charged $0.050. The first live run was on 2026-12-09 on 11.23.0.

<details>
<summary>Who ran it, the command and the trace links</summary>

- **Result.** `PASS` for 4 scenarios. `provider-error` and `provider-error-zdr` run offline only.
- **Run by.** The cell's author. Then a fresh agent with no other context repeated it from this README alone, as a stand-in for step 10 of [Adding a cell](../../../docs/system/README.md#adding-a-cell). It got `PASS` for 4 scenarios at $0.0496, with conversations `chat-a-mxggk90t`, `chat-b-mxggk90t`, `chat-tool-fail-mxggm2j0`, `chat-zdr-mxggndrr` and `chat-reg-mxggofvj`. Its notes on missing steps are folded into [Driving it](#driving-it). No human has run it yet.
- **Command.** `SENTRY_AUTH_TOKEN=... OPENROUTER_API_KEY=... SENTRY_DSN=<storefront-commerce DSN> pnpm --dir tools/checker check examples/chat/js-ai-sdk --mode live`
- **Traces** in `sentry-developer-experience/storefront-commerce`:
  - `two-turns`: [f2b7c559](https://sentry-developer-experience.sentry.io/explore/traces/trace/f2b7c55958bc4e50a4b1e354152ade8d/), [16c448e8](https://sentry-developer-experience.sentry.io/explore/traces/trace/16c448e886274527840d6480667ae355/), [41e57a69](https://sentry-developer-experience.sentry.io/explore/traces/trace/41e57a6914554da8b76e1e2431a3212b/). Conversations `chat-a-mxh3bkxe` (2 turns) and `chat-b-mxh3bkxe`.
  - `tool-failure`: [5cc6e673](https://sentry-developer-experience.sentry.io/explore/traces/trace/5cc6e673735c42f280c8a6008844fdd3/). Conversation `chat-tool-fail-mxh3depd`.
  - `zdr-tenant`: [11a4ecc3](https://sentry-developer-experience.sentry.io/explore/traces/trace/11a4ecc303c6469581d8ccb26a649101/). Conversation `chat-zdr-mxh3ehov` shows no title and no first input, because content is off for that tenant.
  - `regular-tenant`: [5c4b04ed](https://sentry-developer-experience.sentry.io/explore/traces/trace/5c4b04edebdb4dcdabf72310e7ad4e97/). Conversation `chat-reg-mxh3g7rb`.

</details>

## Run it for real

To shop and chat in the browser, copy [.env.example](.env.example) to `.env.local` in this folder. Set `OPENROUTER_API_KEY`, and set `SENTRY_DSN` and `NEXT_PUBLIC_SENTRY_DSN` to your project's DSN. `SENTRY_AUTH_TOKEN` is optional. Without it the build skips the source map upload. Then start the dev server from this folder:

```bash
pnpm dev
```

Open the storefront at `http://localhost:3000` and use the assistant.
