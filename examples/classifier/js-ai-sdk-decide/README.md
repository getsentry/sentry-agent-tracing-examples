# Email triage with the AI SDK decision API

A customer emails "I was charged twice for order 1042", and the app routes it to the billing agent, which looks up the order, answers and gets a score. Sentry shows the routing and the scoring as `decide` spans around the agent run.

To try it, go to [Run it locally](#run-it-locally). You need Node.js 24 and pnpm. You need no API keys.

## What it is

A Fastify inbox built on the Vercel AI SDK. `experimental_decide` asks a decision model, TypeSafe's Jev through OpenRouter, whether an email is for the store and which team answers it. That team's `ToolLoopAgent` writes the reply, and a second decision scores it. An email about banana bread stops after the first decision and gets a fixed reply.

The lesson is that only the decision API produces a `gen_ai.decide` span. A classifier built on structured output, such as `Output.choice`, shows up as an ordinary chat span.

### How tracing works

- **Automatic.** Sentry's [Node SDK](instrument.mjs) traces Fastify requests and Vercel AI SDK calls. The routing and scoring calls produce decision spans. An out-of-scope email stops after routing.
- **App code.** The [handler](app.ts) sets the ticket ID as the conversation ID. Each [team agent](team.ts) supplies its own function ID.
- **Delivery.** The Node SDK sends the trace. On shutdown the handler closes Fastify and waits for Sentry to send any remaining spans.

### Add it to your own app

1. Copy [instrument.mjs](instrument.mjs) and load it before anything else with `node --import ./instrument.mjs`, as the `start` script in [package.json](package.json) does. An AI library imported before it is not traced, and nothing warns you.
2. Call `Sentry.setConversationId(ticketId)` in your handler, as [app.ts](app.ts) does.
3. Give each agent `telemetry: { functionId: "<agent id>" }`, as [team.ts](team.ts) does. Sentry uses it to name the agent.
4. On `SIGTERM`, close your server and then call `Sentry.close(2000)`, as [app.ts](app.ts) does.

This app passes no content option to Sentry, so prompts and replies follow the SDK's default. The decision calls are in [triage.ts](triage.ts). [scenario.ts](scenario.ts), [emulate.yaml](emulate.yaml) and [example.yaml](example.yaml) exist only for the checks, so you can skip them. Each Sentry line beyond the basic setup carries a `sentry-manual: <id>` comment, and [sentry-manual.yaml](sentry-manual.yaml) says why it is there.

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

Each scenario should end with every required check at `pass`, `skipped` or `expected-fail`, and the run with `PASS`. A `pending` check may fail. The results are in `runs/examples/classifier/js-ai-sdk-decide/<scenario>/results.json`. If a check fails for a reason you don't expect, run `pnpm --dir tools/checker run doctor classifier/js-ai-sdk-decide` first.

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

### Live run (maintainers only)

A live run sends the same scenarios to OpenRouter and the `classifier-js-ai-sdk-decide` project in the `sentry-developer-experience` org. It costs less than $0.01. It needs access to that org and the team's 1Password, and the command fetches the model key and the Sentry credentials itself ([from where](../../../docs/system/checker.md#3-live-mode)).

```bash
pnpm --dir tools/checker live classifier/js-ai-sdk-decide
```

Add `--scenario <name>` to run one. A live run takes a few minutes. It can fail `live-sentry-readback` when Sentry is slow to store spans. Run it again if so. Each live scenario prints two trace IDs. The first is only the startup health check.

## Gaps

- **Agent names are missing** (`no-agent-name`, visible). [Each team](team.ts) passes its agent ID as `telemetry.functionId`, and the live check requires Sentry to identify the agent from it. The SDK leaves `gen_ai.agent.name` empty and omits the [function ID on model and tool spans](../../../docs/system/drafts/ai-sdk-agent-name.md), so both raw name checks remain expected failures.

## Gotchas

- `@openrouter/ai-sdk-provider` has no decision models, so decisions go through `@ai-sdk/typesafe-ai` with its base URL set to OpenRouter's. That provider can't add fields to a request, so [triage.ts](triage.ts) adds OpenRouter's privacy setting in a custom `fetch`.
- `instrument.mjs` must load first, with `node --import`. An AI library imported before it is not traced, and nothing warns you.

## Last live run

`PASS` on 2026-12-15 for the [explicit function ID change](https://github.com/getsentry/sentry-agent-tracing-examples/commit/62a647e880145af2ec612c37bd315b9431ef982b), with `@sentry/node` 11.26.0. Both live scenarios passed. Sentry identified the billing agent by function ID, and the out-of-scope ticket ran no agent. Model and tool spans still lacked the ID. OpenRouter charged $0.000334.

- [route](https://sentry-developer-experience.sentry.io/explore/traces/trace/4fb9230c70b644bc87921bda78e3b8cc/) (13 spans)
- [out-of-scope](https://sentry-developer-experience.sentry.io/explore/traces/trace/24557cf149f54c179c740e155848b933/) (5 spans)

<details>
<summary>Previous independent run, 2026-12-11</summary>

- **SDK.** `@sentry/node` 11.26.0
- **Result.** `PASS` for 2 scenarios. `provider-error` runs offline only. `live-sentry-readback` passed, so Sentry stored every span the app sent.
- **Cost.** $0.0003 on OpenRouter
- **Run by.** The cell's author, then a reviewer working from this README on commit `e8aee26`.
- **Traces** in `sentry-developer-experience/classifier-js-ai-sdk-decide`:
  - `route`: [0ba5fedf](https://sentry-developer-experience.sentry.io/explore/traces/trace/0ba5fedf34e1488b8e5b1784022eb71e/) (conversation `ticket-f11c2eb1`)
  - `out-of-scope`: [85c2fc9a](https://sentry-developer-experience.sentry.io/explore/traces/trace/85c2fc9aa8a8414699ddd6bb283a0ddf/) (conversation `ticket-3827b55a`)

</details>

## Run it for real

To send your own emails, set `OPENROUTER_API_KEY` and `SENTRY_DSN` in your shell. [.env.example](.env.example) lists them and the optional model overrides. The same key pays for the decisions and the agents. Then start the server from this folder:

```bash
pnpm start
```

It listens on port 3000, or on `PORT` if you set it. Send an email with `curl -X POST localhost:3000/emails -H 'content-type: application/json' -d '{"ticketId": "demo-1", "body": "I was charged twice for order 1042."}'`.
