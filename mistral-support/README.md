# Order support agent with Mistral

A terminal assistant answers "What item did I order in ORD-1001?" by asking Mistral, looking the order up locally and streaming a reply. Sentry records both Mistral calls with the prompt, the tool request and the reply, and groups the questions of one session into a conversation.

To chat with it, go to [Run it for real](#run-it-for-real). You need Node.js 24.12, pnpm, a Sentry DSN and a Mistral API key. To check it offline with no keys, go to [Run it locally](#run-it-locally). See [Versions](#versions) for supported SDK versions.

## What it is

A terminal chat with two fictional orders, `ORD-1001` and `ORD-1002`. Each question makes two native Mistral calls. The first asks for the `lookup_order` tool, the app runs the lookup itself, and the second call streams the answer.

The lesson is what Sentry records for a raw model client with no agent framework. The Mistral integration traces the model calls by itself. The agent span that groups a turn, and the tool span around the local lookup, are a few lines of optional code that you add.

### How tracing works

- **Automatic.** Sentry's Node SDK turns on its Mistral integration by default when tracing is on. It traces both model calls in a successful turn. The local order lookup has no span by default.
- **App code.** The [SDK setup](instrument.ts) turns on prompt and reply capture with `dataCollection.genAI`. The [terminal app](app.ts) groups turns with a conversation ID. The [optional helpers](tracing.ts) add an agent span around the turn and a tool span around the lookup.
- **Delivery.** The Node SDK sends telemetry to the project selected by `SENTRY_DSN`. The app flushes after each turn and again on exit.

### What Sentry records automatically

Each successful turn produces two automatic Mistral spans:

1. `chat <model>` records the prompt, the tool definition and the `lookup_order` request.
2. `chat <model>` records the returned tool data and the streamed reply.

Both calls share the conversation ID that the app prints. Without the optional helpers, they can be in separate traces. The local lookup has no execution span.

### Optional agent and tool spans

[tracing.ts](tracing.ts) is inactive by default. To connect it, replace the existing import from `orders.ts` in `assistant.ts` with these two imports:

```ts
import { orderTool } from "./orders.ts";
import { lookupOrder } from "./tracing.ts";
```

In `app.ts`, add the `traceTurn` import and replace the existing `await answer(question, failNextTurn)` call inside the `try` block:

```ts
import { traceTurn } from "./tracing.ts";

await traceTurn(() => answer(question, failNextTurn));
```

Restart the app. The agent span groups the turn, and the tool span measures the local lookup. With `/fail`, the first Mistral call completes, the tool fails, and the second model call does not start. The next question retries normally.

### Privacy

This demo records inputs and outputs because all order data is fictional. To leave that content out, set `dataCollection.genAI.inputs` and `dataCollection.genAI.outputs` to `false` in `instrument.ts`. HTTP body and local-variable capture are off separately, in the same block. If you connect `tracing.ts`, omit or redact its tool argument and result attributes yourself. The integration options do not control them.

### Add it to your own app

- [instrument.ts](instrument.ts) initializes Sentry before Mistral loads. Load it with `node --import`, as the `start` script in [package.json](package.json) does, and choose its `dataCollection` settings using [Privacy](#privacy).
- [app.ts](app.ts) runs the terminal conversation. Copy its `Sentry.setConversationId` call at the start of a session and its `Sentry.flush` calls after each turn and on exit.
- [tracing.ts](tracing.ts) contains the optional agent and tool helpers.
- [orders.ts](orders.ts) defines the tool and the in-memory order lookup. [assistant.ts](assistant.ts) makes the two native Mistral calls. Neither has Sentry code.

These files exist only for the checks, so you can skip them:

- [The SDK tests](spans.test.ts) check the spans against a simulated Mistral API.
- [The scenario driver](scenario.ts) runs the [declared cases](example.yaml) with a real or [emulated provider](emulate.yaml).

Each Sentry line beyond the basic setup carries a `sentry-manual: <id>` comment, and [the instrumentation record](sentry-manual.yaml) explains each manual tracing step and known gap.

### Versions

`package.json` sets the minimum versions: Sentry JavaScript SDK 11.11.0 or later, which traces Mistral SDK 3.x. `pnpm install` uses `pnpm-lock.yaml`, which records the latest combination that passed the checks. The [supported versions](https://docs.sentry.io/platforms/javascript/guides/node/configuration/integrations/mistral/#supported-versions) page lists every Mistral version that the integration traces.

`pnpm test` runs the example against a mocked Mistral API, with no API keys. It fails if the installed SDKs do not produce the model, agent and tool spans that this README describes. CI runs it on every change. Each week, Dependabot refreshes the lockfile, and CI repeats the test with the latest release of each SDK, so a new major version fails in CI before it reaches readers.

## Scenarios

The [scenario driver](scenario.ts) feeds questions and the `/fail` command through the [same conversation loop as the terminal](app.ts), with the optional helpers turned on. Run one scenario from the repository root after [setup](#run-it-locally).

| Scenario | What it plays | Command |
| --- | --- | --- |
| `two-turns` | 3 questions in two sessions. Asks what ORD-1001 holds and when that order arrives, then asks about ORD-1002 in a new session. | `pnpm --dir tools/checker check mistral-support --scenario two-turns` |
| `tool-failure` | 1 question. Sends `/fail`, then asks about ORD-1001. The lookup fails and the turn ends without a second model call. | `pnpm --dir tools/checker check mistral-support --scenario tool-failure` |
| `provider-error` | 1 question. The model API fails. Offline only. | `pnpm --dir tools/checker check mistral-support --scenario provider-error` |

## Entry points

- `pnpm start` runs the terminal conversation in [app.ts](app.ts). Type a question, `/fail` to fail the next lookup, or `/quit` to exit.
- The [scenario driver](scenario.ts) calls the same `runSession` loop from `app.ts`, with scripted questions in place of the terminal.

## Driving it

### Run it locally

From a fresh clone, run these from the repository root. You need Node.js 24.12 or later and pnpm. The tests and the offline check use a simulated Mistral API, so they need no credentials and cost nothing.

```bash
pnpm --dir mistral-support install --frozen-lockfile
pnpm --dir mistral-support test
pnpm --dir tools/checker install --frozen-lockfile
pnpm --dir tools/checker run doctor mistral-support
pnpm --dir tools/checker check mistral-support --mode emulated
```

The test exercises the default setup against a simulated Mistral API. The checker runs every scenario and writes the results to `runs/mistral-support/<scenario>/results.json`.

### What the trace shows

With the optional helpers on, each question gets its own trace:

```text
invoke_agent Order Support
  chat <model>
  execute_tool lookup_order
  chat <model>
```

- `two-turns` gives three traces. The first two share one conversation ID, and the third has another.
- `tool-failure` gives a failed `execute_tool lookup_order` span and an error event on the same trace, and no second model call.
- `provider-error` gives a failed model span and an error event on the same trace.

The tool reads a map, so there is no database or HTTP call to verify inside it.

### Live run (maintainers only)

A live run uses the [checker credentials](../tools/checker/README.md). It sends synthetic questions to Mistral Small through OpenRouter and sends traces to the dedicated `mistral-support` project. The interactive app still connects directly to Mistral.

```bash
pnpm --dir tools/checker live mistral-support --max-cost 0.03
```

## Gaps

- **Model spans have no caller name** (`caller`, visible). Sentry Node 11.14.0 leaves the caller name off model spans. Hosted Sentry attributes them to the enclosing Order Support agent. [Draft notes](../docs/system/drafts/mistral-raw-client.md).
- **No agent or tool span by default** (`agent` and `lookup`, worked around). The app runs the tool loop itself, so the optional helpers in [tracing.ts](tracing.ts) start the agent span and trace the lookup. [The instrumentation record](sentry-manual.yaml) tracks these separately from the caller gap.

## Gotchas

- The interactive app calls Mistral directly with `MISTRAL_API_KEY`. The checker's live run goes through OpenRouter instead.
- Without the optional helpers, the two model calls of one question can land in separate traces. The conversation ID still links them.
- Searching for the failed lookup's error event by conversation ID returns no match. See [Last live run](#last-live-run).

## Last live run

On December 16, 2026, an independent run of the [shared terminal session](https://github.com/getsentry/sentry-agent-tracing-examples/commit/ca90f4c388b3a1571948cb94ce74fa35961639c7) passed both live scenarios with Sentry Node 11.14.0 and Mistral SDK 3.5.0. The model calls cost $0.000402.

- The [first question](https://sentry-developer-experience.sentry.io/explore/traces/trace/fff30e749ecd474793975615ff2f2290/), [follow-up](https://sentry-developer-experience.sentry.io/explore/traces/trace/b8deaea8727c47ce9ae5bbd9dde65873/) and [separate conversation](https://sentry-developer-experience.sentry.io/explore/traces/trace/5b788693106941c5baaa8955f9cf96f5/) had distinct traces. Hosted Sentry attributed all nine model and tool calls to Order Support. The Conversations reader matched all three questions and answers.
- The [failed lookup](https://sentry-developer-experience.sentry.io/explore/traces/trace/a871f184c14c4c7d9db86dc60050dd0f/) had a failed tool span and an error event on the same trace. Searching for that event by conversation ID still returned no match.

## Run it for real

You need Node.js 24.12 or later, pnpm, a Sentry DSN, and a Mistral API key for a model that supports tool calling. From this folder:

```bash
pnpm install
cp .env.example .env
```

Set `SENTRY_DSN` and `MISTRAL_API_KEY` in `.env`, then run:

```bash
pnpm typecheck
pnpm start
```

Ask about `ORD-1001` or `ORD-1002`. Use `/fail` to fail the next lookup, then ask the question again to retry. Use `/quit` to exit. Open the printed conversation ID in Sentry's Conversations view to see the turns.
