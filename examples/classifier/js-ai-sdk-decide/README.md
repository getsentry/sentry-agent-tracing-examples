# `classifier/js-ai-sdk-decide`: Acme Store inbox

## What it is

A Fastify app sorts customer emails with the AI SDK. `experimental_decide` asks a decision model (TypeSafe's Jev, through OpenRouter) if an email is for the store and which team answers it. That team's `ToolLoopAgent` writes the reply, and a second decision scores it. The decision API produces a `gen_ai.decide` span. A classifier built on structured output such as `Output.choice` shows up as an ordinary chat span.

### How tracing works

- **Automatic** — Sentry’s [Node SDK](instrument.mjs) traces Fastify requests and Vercel AI SDK calls. The routing and scoring calls produce decision spans. An out-of-scope email stops after routing.
- **App code** — The [handler](app.ts) sets the ticket ID as the conversation ID. Each [team agent](team.ts) supplies its own function ID.
- **Delivery** — The Node SDK sends the trace. On shutdown the handler closes Fastify and waits for Sentry to send any remaining spans.

## Scenarios

`scenario.ts` starts the app, sends one email, and stops the app.

- **`route`** (1 turn): a customer was charged twice. Expected: the billing agent looks up the order and answers, and the reply gets a score.
- **`out-of-scope`** (1 turn): someone asks for a banana bread recipe. Expected: no agent runs, and a fixed reply goes out.
- **`provider-error`** (1 turn, emulated only): the decision API returns HTTP 500.

## Entry points

- `POST /emails` with `{"ticketId": "...", "body": "..."}`. Every scenario uses it.

## Driving it

1. Install, with [pnpm](https://pnpm.io/) and Node 24 or later. No credentials are needed:
   ```bash
   pnpm --dir tools/checker install
   pnpm --dir examples/classifier/js-ai-sdk-decide install
   ```
2. Run offline, against the checker's fake models:
   ```bash
   pnpm --dir tools/checker check examples/classifier/js-ai-sdk-decide
   ```
3. Run live, against OpenRouter and the `classifier-js-ai-sdk-decide` project in `sentry-developer-experience`. It costs less than $0.01. The command fetches the model key and the Sentry credentials itself ([from where](../../../docs/system/checker.md#3-live-mode)):
   ```bash
   pnpm --dir tools/checker live examples/classifier/js-ai-sdk-decide
   ```

Add `--scenario <name>` to run one. A live run takes a few minutes, and can fail `live-sentry-readback` when Sentry is slow to store spans; run it again.

Each scenario should end with every required check at `pass`, `skipped` or `expected-fail`, and the run with `PASS`. A `pending` check may fail. Each live scenario prints two trace ids; the first is only the startup health check. What each trace holds:

- `route`: `http.server POST /emails` → `decide typesafe/jev-1.13`, then `invoke_agent billing-agent`, then a second `decide`. Look for `gen_ai.function_id=billing-agent` on the agent span.
- `out-of-scope`: one `decide` span with ok status, no agent span, no error.
- `provider-error`: the `decide` span has error status, and the error is an issue in the same trace.

## Gaps

[Each team](team.ts) passes its agent ID as `telemetry.functionId`. The live check requires Sentry to identify the agent. The SDK leaves `gen_ai.agent.name` empty and omits the [function ID on model and tool spans](../../../docs/system/drafts/ai-sdk-agent-name.md), so both raw name checks remain expected failures.

## Gotchas

- `@openrouter/ai-sdk-provider` has no decision models, so decisions go through `@ai-sdk/typesafe-ai` with its base URL set to OpenRouter's. That provider can't add fields to a request, so `triage.ts` adds OpenRouter's privacy setting in a custom `fetch`.
- `instrument.mjs` must load first, with `node --import`. An AI library imported before it is silently not traced.

## Last live run

On 2026-12-15 the [explicit function ID change](https://github.com/getsentry/sentry-agent-tracing-examples/commit/62a647e880145af2ec612c37bd315b9431ef982b) passed all 2 live scenarios with `@sentry/node` 11.26.0. Sentry identified the billing agent by function ID. The out-of-scope ticket ran no agent. Model and tool spans still lacked the ID. OpenRouter charged $0.000334.

- [route](https://sentry-developer-experience.sentry.io/explore/traces/trace/4fb9230c70b644bc87921bda78e3b8cc/) (13 spans)
- [out-of-scope](https://sentry-developer-experience.sentry.io/explore/traces/trace/24557cf149f54c179c740e155848b933/) (5 spans)

### Previous independent run

- **Date:** 2026-12-11
- **SDK:** `@sentry/node` 11.26.0
- **Result:** `PASS` (2 scenarios; `provider-error` is emulated-only). `live-sentry-readback` passed: Sentry stored every span the app sent.
- **Cost:** $0.0003 on OpenRouter
- **Run by:** the cell's author, then repeated by a reviewer from this README, on commit `e8aee26`
- **Traces** (in `sentry-developer-experience/classifier-js-ai-sdk-decide`):
  - `route`: [0ba5fedf](https://sentry-developer-experience.sentry.io/explore/traces/trace/0ba5fedf34e1488b8e5b1784022eb71e/) (conversation `ticket-f11c2eb1`)
  - `out-of-scope`: [85c2fc9a](https://sentry-developer-experience.sentry.io/explore/traces/trace/85c2fc9aa8a8414699ddd6bb283a0ddf/) (conversation `ticket-3827b55a`)
