# Email triage with the AI SDK decision API

[All examples](../../../README.md#choose-an-example) · [How tracing works](#how-tracing-works) · [Run it](#driving-it)

## What it is

A customer emails "I was charged twice for order 1042". This Fastify app uses `experimental_decide` to route the email to billing. A `ToolLoopAgent` checks the order and replies. A second decision scores the answer. An unrelated question about banana bread gets a fixed reply after the first decision.

Look for two `gen_ai.decide` spans from TypeSafe's Jev model through OpenRouter. Using `Output.choice` instead would produce a regular chat span.

[Run it locally](#run-it-locally) with Node.js 24 and pnpm. No API keys required.

### How tracing works

- **Automatic.** Sentry's [Node SDK](instrument.mjs) traces Fastify requests and Vercel AI SDK calls. The routing and scoring calls produce decision spans. An out-of-scope email stops after routing.
- **App code.** The [handler](app.ts) sets the ticket ID as the conversation ID. Each [team agent](team.ts) supplies its own function ID.
- **Delivery.** The Node SDK sends the trace. On shutdown the handler closes Fastify and waits for Sentry to send any remaining spans.

### Add it to your own app

1. Copy [instrument.mjs](instrument.mjs) and load it before anything else with `node --import ./instrument.mjs`, as the `start` script in [package.json](package.json) does. An AI library imported before it is not traced, and nothing warns you.
2. Call `Sentry.setConversationId(ticketId)` in your handler, as [app.ts](app.ts) does.
3. Give each agent `telemetry: { functionId: "<agent id>" }`, as [team.ts](team.ts) does. Sentry uses it to name the agent.
4. On `SIGTERM`, close your server and then call `Sentry.close(2000)`, as [app.ts](app.ts) does.

This app passes no content option to Sentry, so prompts and replies follow the SDK's default. The decision calls are in [triage.ts](triage.ts). [scenario.ts](scenario.ts), [emulate.yaml](emulate.yaml) and [example.yaml](example.yaml) exist only for the checks, so you can skip them.

## Scenarios

[scenario.ts](scenario.ts) starts the app, sends one email to `POST /emails`, and stops the app. Run one scenario from the repository root after [setup](#run-it-locally).

| Scenario | What it plays | Command |
| --- | --- | --- |
| `route` | A customer was charged twice. The billing agent looks up the order and answers, and the reply gets a score. | `pnpm --dir tools/checker check classifier/js-ai-sdk-decide --scenario route` |
| `out-of-scope` | Someone asks for a banana bread recipe. No agent runs, and a fixed reply goes out. | `pnpm --dir tools/checker check classifier/js-ai-sdk-decide --scenario out-of-scope` |
| `provider-error` | The decision API returns HTTP 500. Offline only. | `pnpm --dir tools/checker check classifier/js-ai-sdk-decide --scenario provider-error` |

Each scenario plays one turn.

## Entry points

- `POST /emails` with `{"ticketId": "...", "body": "..."}`. Every scenario uses it.

## Driving it

### Run it locally

From a fresh clone, run these from the repository root. You need Node.js 24 or later and [pnpm](https://pnpm.io/). The offline check uses the checker's fake models, so it needs no credentials and costs nothing.

```bash
pnpm --dir tools/checker install
pnpm --dir examples/classifier/js-ai-sdk-decide install
pnpm --dir tools/checker check classifier/js-ai-sdk-decide
```

Look for `PASS` in the summary. The results are in `runs/examples/classifier/js-ai-sdk-decide/<scenario>/results.json`. If a check fails for a reason you don't expect, run `pnpm --dir tools/checker run doctor classifier/js-ai-sdk-decide` first.

### What the trace shows

```text
http.server POST /emails
  decide typesafe/jev-1.13
  invoke_agent billing-agent
  decide typesafe/jev-1.13
```

- `route` gives the full shape above. Look for `gen_ai.function_id=billing-agent` on the agent span.
- `out-of-scope` gives one `decide` span with ok status, no agent span and no error.
- `provider-error` gives a `decide` span with error status, and the error is an issue in the same trace.

## Setup notes

- `@openrouter/ai-sdk-provider` has no decision models, so decisions go through `@ai-sdk/typesafe-ai` with its base URL set to OpenRouter's. That provider can't add fields to a request, so [triage.ts](triage.ts) adds OpenRouter's privacy setting in a custom `fetch`.
- `instrument.mjs` must load first, with `node --import`. An AI library imported before it is not traced, and nothing warns you.

## Run it for real

To send your own emails, set `OPENROUTER_API_KEY` and `SENTRY_DSN` in your shell. [.env.example](.env.example) lists them and the optional model overrides. The same key pays for the decisions and the agents. Then start the server from this folder:

```bash
pnpm start
```

It listens on port 3000, or on `PORT` if you set it. Send an email with `curl -X POST localhost:3000/emails -H 'content-type: application/json' -d '{"ticketId": "demo-1", "body": "I was charged twice for order 1042."}'`.
