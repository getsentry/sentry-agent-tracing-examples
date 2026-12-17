# Bike shop support with Vercel AI SDK

[All examples](../../../README.md#choose-an-example) · [How tracing works](#how-tracing-works) · [Known gaps](#gaps)

## What it is

A rider asks "How long will the shop hold my repaired bike?" in a command-line app. A Vercel AI SDK agent calls its `lookupArticle` tool, which finds the nearest shop note in PostgreSQL with pgvector, and answers "17 days" from that note. In Sentry, the trace shows the retrieval inside the tool span before the answer: two embedding calls and the PostgreSQL queries. The note also holds a work order number, so the example shows how to keep the retrieved record out of Sentry while the question and answer stay in the trace.

[Run it locally](#driving-it) with Node 24, pnpm and a running Docker engine. No accounts or keys required.

### How tracing works

The command loads the [Sentry setup](instrument.mjs) with `node --import` before any other import. `@sentry/node` 11.27.0 then records these without extra code:

- The agent run, both model calls, the tool call and both embedding calls, through its Vercel AI integration.
- The PostgreSQL connection and queries inside the tool, through its PostgreSQL integration. The app needs no custom database span.
- Prompts, replies, tool results and the messages sent to each model call. The integration records content by default.

This app adds the lines below. Each one carries a `sentry-manual:` comment naming its entry in [sentry-manual.yaml](sentry-manual.yaml).

- [scenario.ts](scenario.ts) wraps the run in a `cli` span (`cli-trace`), sets a fresh conversation ID (`conversation-id`), passes the agent ID as `telemetry.functionId` (`function-id`) and waits for Sentry to send before it exits (`flush-on-exit`).
- A `beforeSendSpan` hook in [instrument.mjs](instrument.mjs), `redactNotes`, deletes `gen_ai.tool.call.result` and drops tool messages from `gen_ai.input.messages` (`private-notes`). The note shows up twice, as the tool result and again as input to the next model call, so the hook removes both.

To adapt the example, copy `instrument.mjs` and the marked lines in `scenario.ts`. The demo turns the hook off for `public-article` by reading the scenario name from `process.argv[2]`. In your app, apply it to the tools that return private records. Some code exists only for the checks, and you can leave it out:

- The `CHECKER_EVIDENCE_FILE` block and the answer checks that throw in `scenario.ts`.
- The `postgresql://127.0.0.1:1/unavailable` connection string that forces the `tool-failure` outage.
- The temporary table that `nearestNote` fills on each run. A real app indexes its documents once.

## Scenarios

Run each command from the repository root after the [setup in Driving it](#driving-it). Each plays one turn with a scripted model, a fresh pgvector database and [Sentry Local](https://cli.sentry.dev/commands/local/).

| Scenario | What it plays | Command |
| --- | --- | --- |
| `answer` | The shop will hold the bike for 17 days. The trace keeps the question and answer but omits the repair note. | `pnpm --dir tools/checker check rag/js-ai-sdk-rag --scenario answer` |
| `tool-failure` | The database is unreachable. The agent reports that the shop records are unavailable. | `pnpm --dir tools/checker check rag/js-ai-sdk-rag --scenario tool-failure` |
| `public-article` | Searches the public shop guide for opening hours. The tool result stays in the trace. | `pnpm --dir tools/checker check rag/js-ai-sdk-rag --scenario public-article` |

## Entry points

The command line is the only entry point. Each run starts a new conversation.

## Driving it

### Check it offline

From a fresh clone, start Docker and run these commands at the repository root.

```sh
pnpm --dir tools/checker install --frozen-lockfile
pnpm --dir examples/rag/js-ai-sdk-rag install --frozen-lockfile
pnpm --dir tools/checker run doctor rag/js-ai-sdk-rag
pnpm --dir tools/checker check rag/js-ai-sdk-rag
```

The last command runs all three scenarios. Expect `PASS` for each, including the known gaps below. The checker starts a fresh `pgvector/pgvector:pg17` container for each scenario and sets `DATABASE_URL` for it. Each scenario folder under `runs/examples/rag/js-ai-sdk-rag/` holds `capture.ndjson`, which is everything the SDK sent.

### What to look for in the trace

Each trace has two chat calls with the lookup between them. The tool embeds the question and the note titles, then runs a cosine-distance search.

- `answer` replies with 17 days. The tool span has no result, and the second chat call's input has no tool message. The work order `RG-9173` appears nowhere in the capture.
- `public-article` replies with the 10 am opening time. Its tool result, "The shop opens at 10 am.", stays on the tool span.
- In `tool-failure`, the lookup fails with `ECONNREFUSED` and its tool span has error status. The final chat call still succeeds and says the records are unavailable.

To total token use, add up the four model calls. The agent total covers only the two chat calls.

<details>
<summary>Paid check with hosted Sentry for maintainers</summary>

This paid run sends real model requests through OpenRouter and traces to the `rag-js-ai-sdk-rag` project in the team's Sentry organization. It still uses a local pgvector container. The [live command](../../../docs/system/checker.md#3-live-mode) fetches its own credentials from the team's 1Password account and the signed-in Sentry CLI. You don't need it to use or adapt the example.

```sh
pnpm --dir tools/checker live rag/js-ai-sdk-rag --max-cost 0.03
```

Open the printed trace links. The live check also requires Sentry to identify the `bike-support` agent.

</details>

## Gaps

- The [agent](scenario.ts) sets `telemetry.functionId` to `bike-support`. The SDK sends `gen_ai.function_id` only on the agent span and leaves [the agent name](../../../docs/system/drafts/ai-sdk-agent-name.md) empty on the agent and its children (`no-agent-name`). The `agents-named` and `agent-name-on-children` checks are expected failures.
- The [failed lookup](../../../docs/system/drafts/vercel-ai-tool-error-type.md) has error status but no `error.type` (`no-tool-error-type`). The `failed-tool-is-error` check is an expected failure.
- The database exception reached the right trace, but its separate error event lacked the conversation tag. The checker reports this as a pending check.

[sentry-manual.yaml](sentry-manual.yaml) lists every check and workaround with its reason.

## Gotchas

The model sees the synthetic work order. The privacy hook removes its tool result from both the tool span and the next model input before they reach Sentry. Local `calls.json` files still contain the original model requests. Use synthetic data only.

The first run downloads the pgvector image. The offline check uses Sentry Local and a scripted model.

## Last live run

On 2026-12-15 the [explicit function ID change](https://github.com/getsentry/sentry-agent-tracing-examples/commit/62a647e880145af2ec612c37bd315b9431ef982b) passed all 3 live scenarios with `@sentry/node` 11.27.0. Sentry identified the bike support agent by function ID in all three traces. Model and tool spans still lacked the ID. OpenRouter charged $0.000083.

- [answer](https://sentry-developer-experience.sentry.io/explore/traces/trace/5f5187d94dfd4f99a9119805cb8c4ac4/) (16 spans)
- [tool-failure](https://sentry-developer-experience.sentry.io/explore/traces/trace/efbd69e5b39740e99d776ea0f190ce8f/) (12 spans)
- [public-article](https://sentry-developer-experience.sentry.io/explore/traces/trace/0bc350c479e245b7988a2e34540cd356/) (16 spans)

<details>
<summary>Previous independent run</summary>

An independent run on 2026-12-15 UTC at [`24991b7`](https://github.com/getsentry/sentry-agent-tracing-examples/commit/24991b76c557b87368e2a9ff1203c4ffb1b8b595) with `@sentry/node` 11.27.0 returned **PASS+NOTES**, which means it passed with the known gaps noted. Sentry stored all 44 captured spans. OpenRouter charged $0.000083.

- [answer](https://sentry-developer-experience.sentry.io/explore/traces/trace/f4ed0474c3ac4a7b93d30c1cc09d554d/) (16 spans)
- [tool-failure](https://sentry-developer-experience.sentry.io/explore/traces/trace/72b4ee5faa5e4a5a9f93410ccb4589e1/) (12 spans)
- [public-article](https://sentry-developer-experience.sentry.io/explore/traces/trace/8daeee729d294d1eb9292bcd9c8e0190/) (16 spans)

</details>

## Run it for real

Export the variables in [.env.example](.env.example): `SENTRY_DSN`, `OPENROUTER_API_KEY`, `DATABASE_URL` and the optional `MODEL_BASE_URL`. Point `DATABASE_URL` at a PostgreSQL database with the `vector` extension enabled and permission to create temporary tables. These runs make paid model calls. After the install above, run one scenario from `examples/rag/js-ai-sdk-rag`.

```sh
cd examples/rag/js-ai-sdk-rag
pnpm scenario answer
pnpm scenario tool-failure
pnpm scenario public-article
```

The CLI creates a temporary table and indexes two sample titles per run. In a production app, index the documents once and reuse the index.
