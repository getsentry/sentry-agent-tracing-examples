# Bike shop support with Vercel AI SDK

## What it is

A rider asks how long the shop will keep a repaired bike. This Vercel AI SDK agent uses a tool to find the nearest note in PostgreSQL with pgvector, then answers from the note.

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

The [ledger](sentry-manual.yaml) lists two gaps. Sentry leaves the [agent name](../../../docs/system/drafts/ai-sdk-agent-name.md) empty on the agent and its children, and the [failed lookup](../../../docs/system/drafts/vercel-ai-tool-error-type.md) has error status but no `error.type`. For total token use, sum the four model calls. The agent total covers only the chat calls.

## Gotchas

The model sees the synthetic work order. The privacy hook removes its tool result from both the tool span and the next model input before they reach Sentry. Local `calls.json` files still contain the original model requests. Use synthetic data only.

The checker starts a fresh PostgreSQL container for each scenario. Its first run downloads the pgvector image. Emulation uses Sentry Local and a scripted model. Live checks use OpenRouter and the `rag-js-ai-sdk-rag` Sentry project.

## Last live run

2026-12-14 · @sentry/node 11.27.0 · `PASS` for all three scenarios on the local working tree before commit. OpenRouter cost $0.000083. Sentry returned all 44 spans.

Open the Sentry traces for [answer](https://sentry-developer-experience.sentry.io/explore/traces/trace/9d054dcf786243ffb128692159c80782/), [tool-failure](https://sentry-developer-experience.sentry.io/explore/traces/trace/605a3c6e4dd142369a8d2020741e1ba9/), and [public-article](https://sentry-developer-experience.sentry.io/explore/traces/trace/8dc8c608376546b4bd524cad44cc881e/).

## Run it for real

Export the variables in [.env.example](.env.example) and run one of the scenario commands above. Use a PostgreSQL database with the `vector` extension enabled and permission to create temporary tables. The CLI creates a temporary table and indexes two sample titles per run. In a production app, index the documents once and reuse the index.
