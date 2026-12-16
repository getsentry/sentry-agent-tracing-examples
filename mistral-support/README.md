# Mistral Support Agent

A terminal assistant looks up two fictional orders. See [Versions](#versions) for supported SDK versions.

## How tracing works

- **Automatic** — Sentry’s Node SDK enables its Mistral integration by default when tracing is on. It traces both model calls in a successful turn. The local order lookup has no span by default.
- **App code** — The [SDK setup](instrument.ts) explicitly enables prompt and reply capture with `dataCollection.genAI`. The [terminal app](app.ts) groups turns with a conversation ID. The [optional helpers](tracing.ts) add an agent span around the turn and a tool span around the lookup.
- **Delivery** — The Node SDK sends telemetry to the project selected by `SENTRY_DSN`. The app flushes after each turn and again on exit.

## Before You Start

You need Node.js 24.12 or later, pnpm, a Sentry DSN, and a Mistral API key for a
model that supports tool calling.

```bash
pnpm install
cp .env.example .env
```

Set `SENTRY_DSN` and `MISTRAL_API_KEY` in `.env`, then run:

```bash
pnpm typecheck
pnpm start
```

Ask about `ORD-1001` or `ORD-1002`. Use `/fail` to fail the next lookup, then
ask the question again to retry. Use `/quit` to exit.

## What Sentry Records Automatically

Each successful turn produces two automatic Mistral spans:

1. `chat <model>` records the prompt, tool definition, and `lookup_order` request.
2. `chat <model>` records the returned tool data and streamed reply.

Both calls share the conversation ID printed by the app. Without the optional
helpers, they can be in separate traces. The local lookup has no execution span.

## Optional Agent and Tool Spans

`tracing.ts` is inactive by default. To connect it, replace the existing import
from `orders.ts` in `assistant.ts` with these two imports:

```ts
import { orderTool } from "./orders.ts";
import { lookupOrder } from "./tracing.ts";
```

In `app.ts`, add the `traceTurn` import and replace the existing
`await answer(question, failNextTurn)` call inside the `try` block:

```ts
import { traceTurn } from "./tracing.ts";

await traceTurn(() => answer(question, failNextTurn));
```

Restart the app. The agent span groups the turn, and the tool span measures the
local lookup. With `/fail`, the first Mistral call completes, the tool fails,
and the second model call does not start. The next question retries normally.

## Verify the example

The [scenario driver](scenario.ts) feeds questions and the `/fail` command through the [same conversation loop as the terminal](app.ts). It enables the optional helpers for the checks. Run these commands from the repository root with Node 24.12 or later.

```bash
pnpm --dir mistral-support install --frozen-lockfile
pnpm --dir mistral-support test
pnpm --dir tools/checker install --frozen-lockfile
pnpm --dir tools/checker run doctor mistral-support
pnpm --dir tools/checker check mistral-support --mode emulated
```

The first test exercises the default setup against a simulated Mistral API. The shared checker sends three questions in two conversations through the native Mistral client. Each question gets its own trace. A failed lookup ends the turn without a second model call. An offline provider failure must produce a failed model span and an error event on the same trace. The tool reads a map, so there is no database or HTTP call to verify inside it.

For a live run with the [checker credentials](../tools/checker/README.md), use the command below. It sends synthetic questions to Mistral Small through OpenRouter and traces to the dedicated `mistral-support` project. The interactive app still connects directly to Mistral.

```bash
pnpm --dir tools/checker live mistral-support --max-cost 0.03
```

Sentry Node 11.14.0 leaves the caller name off model spans. Hosted Sentry attributes them to the enclosing Order Support agent. The [instrumentation record](sentry-manual.yaml) tracks this separately from the optional code that creates the agent and tool spans.

## Last live run

On December 16, 2026, an independent run of the [shared terminal session](https://github.com/getsentry/sentry-agent-tracing-examples/commit/ca90f4c388b3a1571948cb94ce74fa35961639c7) passed both live scenarios with Sentry Node 11.14.0 and Mistral SDK 3.5.0. The model calls cost $0.000402.

- The [first question](https://sentry-developer-experience.sentry.io/explore/traces/trace/fff30e749ecd474793975615ff2f2290/), [follow-up](https://sentry-developer-experience.sentry.io/explore/traces/trace/b8deaea8727c47ce9ae5bbd9dde65873/) and [separate conversation](https://sentry-developer-experience.sentry.io/explore/traces/trace/5b788693106941c5baaa8955f9cf96f5/) had distinct traces. Hosted Sentry attributed all nine model and tool calls to Order Support. The Conversations reader matched all three questions and answers.
- The [failed lookup](https://sentry-developer-experience.sentry.io/explore/traces/trace/a871f184c14c4c7d9db86dc60050dd0f/) had a failed tool span and an error event on the same trace. Searching for that event by conversation ID still returned no match.

## Privacy

This demo records inputs and outputs because all order data is fictional.
Set `dataCollection.genAI.inputs` and `dataCollection.genAI.outputs` to `false`
in `instrument.ts` to exclude that content. HTTP body and local-variable capture
are disabled separately. If you connect `tracing.ts`, omit or redact its tool argument and
result attributes separately; the integration options do not control them.

## Files

- `instrument.ts` initializes Sentry before Mistral loads.
- `orders.ts` defines the tool and in-memory order lookup.
- `assistant.ts` makes the two native Mistral calls.
- `app.ts` runs the terminal conversation.
- `tracing.ts` contains the optional agent and tool helpers.
- [The SDK tests](spans.test.ts) check the spans against a simulated Mistral API.
- [The scenario driver](scenario.ts) runs the [declared cases](example.yaml) with a real or [emulated provider](emulate.yaml).
- [The instrumentation record](sentry-manual.yaml) explains each manual tracing step and known gap.

## Versions

`package.json` sets the minimum versions: Sentry JavaScript SDK 11.11.0 or
later, which traces Mistral SDK 3.x. `pnpm install` uses `pnpm-lock.yaml`, which
records the latest combination that passed the checks. The
[supported versions](https://docs.sentry.io/platforms/javascript/guides/node/configuration/integrations/mistral/#supported-versions)
page lists every Mistral version that the integration traces.

`pnpm test` runs the example against a mocked Mistral API, with no API keys.
It fails if the installed SDKs do not produce the model, agent, and tool spans
that this README describes. CI runs it on every change. Each week, Dependabot
refreshes the lockfile, and CI repeats the test with the latest release of each
SDK, so a new major version fails in CI before it reaches readers.
