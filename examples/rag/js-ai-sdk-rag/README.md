# Bike shop support with Vercel AI SDK

## What it is

A rider asks how long the shop will keep a repaired bike. This Vercel AI SDK agent uses a tool to find the nearest note in PostgreSQL with pgvector, then answers from the note.

### How tracing works

- **Automatic** — Sentry’s Node SDK traces the Vercel AI agent, model calls, tool and embeddings. Its PostgreSQL integration traces the queries inside the tool.
- **App code** — The [command](scenario.ts) starts the trace and supplies the conversation and function IDs. A [span hook](instrument.mjs) removes private notes from both the tool result and the next model call’s input.
- **Delivery** — The Node SDK sends the filtered spans. The command waits for delivery before exiting.

## Scenarios

| Command | What to expect |
| --- | --- |
| `pnpm scenario answer` | The shop will hold the bike for 17 days. The trace keeps the question and answer but omits the repair note. |
| `pnpm scenario tool-failure` | The database is unreachable. The agent reports that the shop records are unavailable. |
| `pnpm scenario public-article` | Search the public shop guide. The tool result stays in the trace. |

## Entry points

The command line is the only entry point. Each run starts a new conversation.

## Driving it

With Node 24, pnpm and Docker running, install this example with `pnpm install --frozen-lockfile`. Run the following commands from the repository root.

```sh
pnpm --dir tools/checker install --frozen-lockfile
pnpm --dir tools/checker run doctor rag/js-ai-sdk-rag
pnpm --dir tools/checker run check rag/js-ai-sdk-rag --mode emulated
pnpm --dir tools/checker run live rag/js-ai-sdk-rag --max-cost 0.75
```

Check the scenario results in `runs/examples/rag/js-ai-sdk-rag/<scenario>/capture.ndjson` or open the trace in Sentry. Expect two chat calls with a lookup between them. The tool embeds the question and the index titles, then runs a cosine-distance search. In `tool-failure`, the lookup should fail and the final call should still succeed.

## Gaps

Vercel AI SDK creates the agent, chat, embedding and tool spans. The PostgreSQL integration also traces connections and queries, so this app needs no custom database span.

The [agent](scenario.ts) sets `telemetry.functionId` to `bike-support`. The live check requires Sentry to identify that agent. The SDK sends `gen_ai.function_id` only on the agent span and leaves [the agent name](../../../docs/system/drafts/ai-sdk-agent-name.md) empty on the agent and its children.

The [failed lookup](../../../docs/system/drafts/vercel-ai-tool-error-type.md) has error status but no `error.type`. See the [ledger](sentry-manual.yaml) for both gaps. For total token use, sum the four model calls. The agent total covers only the chat calls.

The database exception reached the right trace but its separate error event lacked the conversation tag. The checker reports this as a pending check.

## Gotchas

The model sees the synthetic work order. The privacy hook removes its tool result from both the tool span and the next model input before they reach Sentry. Local `calls.json` files still contain the original model requests. Use synthetic data only.

The checker starts a fresh PostgreSQL container for each scenario. Its first run downloads the pgvector image. Emulation uses Sentry Local and a scripted model. Live checks use OpenRouter and the `rag-js-ai-sdk-rag` Sentry project.

## Last live run

On 2026-12-15 the [explicit function ID change](https://github.com/getsentry/sentry-agent-tracing-examples/commit/62a647e880145af2ec612c37bd315b9431ef982b) passed all 3 live scenarios with `@sentry/node` 11.27.0. Sentry identified the bike support agent by function ID in all three traces. Model and tool spans still lacked the ID. OpenRouter charged $0.000083.

- [answer](https://sentry-developer-experience.sentry.io/explore/traces/trace/5f5187d94dfd4f99a9119805cb8c4ac4/) (16 spans)
- [tool-failure](https://sentry-developer-experience.sentry.io/explore/traces/trace/efbd69e5b39740e99d776ea0f190ce8f/) (12 spans)
- [public-article](https://sentry-developer-experience.sentry.io/explore/traces/trace/0bc350c479e245b7988a2e34540cd356/) (16 spans)

### Previous independent run

An independent run on 2026-12-15 UTC at [`24991b7`](https://github.com/getsentry/sentry-agent-tracing-examples/commit/24991b76c557b87368e2a9ff1203c4ffb1b8b595) with `@sentry/node` 11.27.0 returned **PASS+NOTES**. Sentry stored all 44 captured spans. OpenRouter charged $0.000083.

- [answer](https://sentry-developer-experience.sentry.io/explore/traces/trace/f4ed0474c3ac4a7b93d30c1cc09d554d/) (16 spans)
- [tool-failure](https://sentry-developer-experience.sentry.io/explore/traces/trace/72b4ee5faa5e4a5a9f93410ccb4589e1/) (12 spans)
- [public-article](https://sentry-developer-experience.sentry.io/explore/traces/trace/8daeee729d294d1eb9292bcd9c8e0190/) (16 spans)

## Run it for real

Export the variables in [.env.example](.env.example) and run one of the scenario commands above. Use a PostgreSQL database with the `vector` extension enabled and permission to create temporary tables. The CLI creates a temporary table and indexes two sample titles per run. In a production app, index the documents once and reuse the index.
