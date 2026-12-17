# `multi-agent/js-mastra`: Acme Events

## What it is

A Fastify app with three Mastra agents (`multi-agent` row, `js` column). A planner asks a venue agent and a catering agent, which run as its tools, and then answers the customer.

### How tracing works

- **Automatic** — Sentry’s [Node SDK](instrument.mjs) traces the Fastify request and Mastra’s planner, delegates and tools. The pinned integration groups each agent’s model calls into one chat span.
- **App code** — The [request handler](app.ts) sets the event ID as the conversation ID so the planner and both delegates share it.
- **Delivery** — The Node SDK sends the spans. On shutdown the app closes Fastify and waits for Sentry to finish sending.

## Scenarios

`scenario.ts` starts the app, sends one message, and stops the app.

- **`delegate`** (1 turn): plan a party. Expected: the planner asks both agents and puts their answers together.
- **`tool-failure`** (1 turn): cancel booking `BK-404`, which does not exist, so the venue agent's `cancelVenue` throws.

## Entry points

- `POST /events` with `{"eventId": "...", "message": "..."}`. Every scenario uses it.

## Driving it

1. Install, with [pnpm](https://pnpm.io/) and Node 24 or later. No credentials are needed:
   ```bash
   pnpm --dir tools/checker install
   pnpm --dir examples/multi-agent/js-mastra install
   ```
2. Run offline, against the checker's fake models:
   ```bash
   pnpm --dir tools/checker check examples/multi-agent/js-mastra
   ```
3. Run live, against OpenRouter and the `multi-agent-js-mastra` project in `sentry-developer-experience`. It costs less than $0.01. The command fetches the model key and the Sentry credentials itself ([from where](../../../docs/system/checker.md#3-live-mode)):
   ```bash
   pnpm --dir tools/checker live examples/multi-agent/js-mastra
   ```

Add `--scenario <name>` to run one. A live run takes a few minutes, and can fail `live-sentry-readback` when Sentry is slow to store spans; run it again.

Each scenario should end with every required check at `pass`, `skipped` or `expected-fail`, and the run with `PASS`. A `pending` check may fail. Each live scenario prints two trace ids; the first is only the startup health check. What each trace holds:

- `delegate`: `http.server POST /events` → `invoke_agent event-planner`, with `invoke_agent venue-agent` and `invoke_agent catering-agent` inside it, each under the `execute_tool` span that called it. All share one conversation.
- `tool-failure`: the `execute_tool cancelVenue` span has error status, and the error is an issue in the same trace.

## Gaps

- **One chat span per agent, not per model call** (`one-chat-span-per-agent`, visible). Tools and subagents sit inside it. [Draft issue](../../../docs/system/drafts/mastra-model-call-spans.md).
- **Messages are in Mastra's own format** (`message-format`, visible). Live checks compare the planner’s question and answer with the Conversations API. The [message panel replay](../../../tools/checker/outcomes.md#mastra-where-did-the-answer-go) showed blank answers in both scenarios even though both reached Sentry. [Proposed fix](https://github.com/getsentry/sentry-javascript/pull/27454).
- **The SDK omits the caller on tool spans.** Hosted Sentry returned the correct caller on all six sampled tools (`no-agent-name-on-tools`, visible). [Closed proposal](https://github.com/getsentry/sentry-javascript/pull/27452).

## Gotchas

- `@mastra/observability` must be installed, though nothing here imports it. Sentry loads it to turn on Mastra's tracing, and without it there are no agent spans.
- The agents must belong to a `Mastra` instance. Sentry hooks that class's constructor.
- `instrument.mjs` must load first, with `node --import`. An AI library imported before it is silently not traced.
- Mastra passes the planner's instructions and the customer's message to each subagent, so they show up in the subagents' chat spans too.

## Last live run

- **Date:** 2026-12-11
- **SDK:** `@sentry/node` 11.26.0
- **Result:** `PASS` (2 scenarios). `live-sentry-readback` passed: Sentry stored every span the app sent.
- **Cost:** $0.0019 on OpenRouter
- **Run by:** the cell's author, then repeated by a reviewer from this README, on commit `e8aee26`
- **Traces** (in `sentry-developer-experience/multi-agent-js-mastra`):
  - `delegate`: [11a7d089](https://sentry-developer-experience.sentry.io/explore/traces/trace/11a7d089bd4d499380c19d6dc8053fe2/) (conversation `event-8405b560`)
  - `tool-failure`: [e306fe31](https://sentry-developer-experience.sentry.io/explore/traces/trace/e306fe31298043e892824228b96b067a/) (conversation `event-7df3350d`)
