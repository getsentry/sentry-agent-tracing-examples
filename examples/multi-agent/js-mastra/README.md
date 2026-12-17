# Plan an event with Mastra agents that delegate

## What it is

A customer asks "Plan a party for 40 guests on Dec 18: I need a venue and food." A Fastify app passes the message to a Mastra planner agent. The planner asks a venue agent and a catering agent, each through a tool call, and then writes one answer. In Sentry, you see one trace and one conversation, with each helper agent's spans inside the planner's tool call that asked it.

The lesson is delegation in one process. The planner waits for each helper and keeps control. Sentry traces all three agents and their tools without app code. The app adds one line to set the conversation ID.

To try it, go to [Driving it](#driving-it). The offline check needs Node 24 or later and pnpm. It needs no keys or accounts.

### Handoffs and delegation

The three multi-agent examples split work in different ways, and the trace shape follows.

- **Delegation in one process.** Here, Mastra runs each helper agent as a tool of the planner. The helper's `invoke_agent` span sits inside the planner's `execute_tool` span, and the planner writes the final answer.
- **Handoff.** In the [OpenAI Agents example](../python-openai-agents/README.md), the planner passes the conversation to the next agent and stops. The agents appear side by side, and the last one answers.
- **Delegation across processes.** In the [Vercel Board example](../js-board/README.md), helpers run as separate processes and the app carries the trace context through task labels.

### How tracing works

- **Automatic.** The Sentry Node SDK, set up in [`instrument.mjs`](instrument.mjs), traces the Fastify request and Mastra's planner, helper agents and tools. Each agent's model calls are grouped into one chat span. `@sentry/node` records prompts and replies by default.
- **App code.** The [request handler](app.ts) calls `Sentry.setConversationId` with the event ID, so the planner and both helpers share one conversation.
- **Delivery.** On `SIGTERM`, [`app.ts`](app.ts) closes Fastify and calls `Sentry.close` so the last batch of spans is sent.

To copy this into your app, you need these pieces.

1. [`instrument.mjs`](instrument.mjs), loaded first with `node --import`. An AI library imported before it is not traced.
2. `@mastra/observability` installed, even though nothing imports it. Sentry loads it to turn on Mastra's tracing.
3. Your agents registered on a `Mastra` instance, as in [`mastra.ts`](mastra.ts). Sentry hooks that class's constructor.
4. The `setConversationId` call and the `SIGTERM` handler from [`app.ts`](app.ts).

[`scenario.ts`](scenario.ts) and [`emulate.yaml`](emulate.yaml) exist only for the checks. Skip them when you adapt the app.

Mastra passes the planner's instructions and the customer's message to each helper, so that text also appears in the helpers' chat spans.

## Scenarios

| Scenario | What it plays | Run one offline from the repo root |
| --- | --- | --- |
| `delegate` | Plan a party. The planner asks both agents and combines their answers. | `pnpm --dir tools/checker check multi-agent/js-mastra --scenario delegate` |
| `tool-failure` | Cancel booking `BK-404`, which does not exist. The venue agent's `cancelVenue` tool throws. | `pnpm --dir tools/checker check multi-agent/js-mastra --scenario tool-failure` |

Each scenario is one turn. [`scenario.ts`](scenario.ts) starts the app, sends one message and stops the app.

## Entry points

- `POST /events` with `{"eventId": "...", "message": "..."}`. Every scenario uses it. The app also serves `GET /health`, which the scenario driver polls before it sends.

## Driving it

From a fresh clone, run these from the repo root. You need Node 24 or later and [pnpm](https://pnpm.io/). The offline check uses scripted model replies and a local stand-in for Sentry, so it needs no keys.

```sh
pnpm --dir tools/checker install --frozen-lockfile
pnpm --dir examples/multi-agent/js-mastra install --frozen-lockfile
pnpm --dir tools/checker check multi-agent/js-mastra
```

Each scenario should end with every required check at `pass`, `skipped` or `expected-fail`, and the run with `PASS`. A `pending` check may fail. The checker writes what it captured under `runs/examples/multi-agent/js-mastra/<scenario>/`.

What each trace holds:

- `delegate` has `http.server POST /events` at the top, then `invoke_agent event-planner`. Inside it are `invoke_agent venue-agent` and `invoke_agent catering-agent`, each under the `execute_tool` span that called it. All spans share one conversation ID.
- `tool-failure` has an `execute_tool cancelVenue` span with error status. The error is an issue in the same trace.

<details>
<summary>Live check, for maintainers</summary>

The live check calls OpenRouter and sends to the `multi-agent-js-mastra` project in the `sentry-developer-experience` org. It costs less than $0.01. It reads the OpenRouter key from the team's 1Password and the Sentry credentials from a logged-in `sentry` CLI, as described in [live mode](../../../docs/system/checker.md#3-live-mode).

```sh
pnpm --dir tools/checker live multi-agent/js-mastra
```

Add `--scenario <name>` to run one. A live run takes a few minutes. It can fail `live-sentry-readback` when Sentry is slow to store spans. Run it again. Each live scenario prints two trace IDs. The first is only the startup health check.

</details>

## Gaps

These are recorded in the [manual instrumentation ledger](sentry-manual.yaml).

- **One chat span per agent, not per model call** (`one-chat-span-per-agent`, visible). Tools and helper agents sit inside it. [Draft issue](../../../docs/system/drafts/mastra-model-call-spans.md).
- **Messages are in Mastra's own format** (`message-format`, visible). Live checks compare the planner's question and answer with the Conversations API. The [message panel replay](../../../tools/checker/outcomes.md#mastra-where-did-the-answer-go) showed blank answers in both scenarios even though both reached Sentry. [Proposed fix](https://github.com/getsentry/sentry-javascript/pull/27454).
- **The SDK omits the caller on tool spans** (`no-agent-name-on-tools`, visible). Hosted Sentry returned the correct caller on all six sampled tools. [Closed proposal](https://github.com/getsentry/sentry-javascript/pull/27452).
- The conversation ID and the flush on exit are app choices (`conversation-id`, `flush-on-exit`).

## Gotchas

- Without `@mastra/observability` installed, there are no agent spans.
- Agents created outside a `Mastra` instance are not traced.
- If `instrument.mjs` is not loaded first with `node --import`, the AI library is silently not traced.

## Last live run

- **Date.** 2026-12-11
- **SDK.** `@sentry/node` 11.26.0
- **Result.** `PASS` (2 scenarios). `live-sentry-readback` passed, so Sentry stored every span the app sent.
- **Cost.** $0.0019 on OpenRouter
- **Run by.** The example's author, then repeated by a reviewer from this README, on commit `e8aee26`
- **Traces** in `sentry-developer-experience/multi-agent-js-mastra`:
  - `delegate` trace [11a7d089](https://sentry-developer-experience.sentry.io/explore/traces/trace/11a7d089bd4d499380c19d6dc8053fe2/) (conversation `event-8405b560`)
  - `tool-failure` trace [e306fe31](https://sentry-developer-experience.sentry.io/explore/traces/trace/e306fe31298043e892824228b96b067a/) (conversation `event-7df3350d`)

## Run it for real

Run the app with your own keys. Model calls go to OpenRouter.

```sh
cd examples/multi-agent/js-mastra
pnpm install --frozen-lockfile
export SENTRY_DSN=<your project DSN>
export OPENROUTER_API_KEY=<your OpenRouter key>
pnpm scenario delegate
```

To send your own message, run `pnpm start` instead. It listens on port 3000, or on `PORT` if set. Then post to it from another terminal.

```sh
curl -s localhost:3000/events -H 'content-type: application/json' \
	-d '{"eventId": "event-1", "message": "Plan a party for 40 guests on Dec 18: I need a venue and food."}'
```

[`.env.example`](.env.example) lists every variable, including the optional `OPENROUTER_MODEL`.
