# Bike shop support with LangChain

## What it is

A rider asks how long the shop will keep a repaired bike. This LangChain agent uses a tool to find the nearest note in PostgreSQL with pgvector, then answers from the note.

## Scenarios

| Command | What to expect |
| --- | --- |
| `uv run --no-sync python scenario.py answer` | The shop will hold the bike for 17 days. The trace keeps the question and answer but omits the repair note. |
| `uv run --no-sync python scenario.py tool-failure` | The database is unreachable. The agent reports that the shop records are unavailable. |
| `uv run --no-sync python scenario.py public-article` | Search the public shop guide. The tool result stays in the trace. |

## Entry points

The command line is the only entry point. Each run starts a new conversation.

## Driving it

Install uv with Python 3.13 or newer. From this directory run `uv sync --frozen`. The checker needs Node 24, pnpm and a running Docker engine. Run the following commands from the repository root.

```sh
pnpm --dir tools/checker install --frozen-lockfile
pnpm --dir tools/checker run doctor rag/python-langchain
pnpm --dir tools/checker run check rag/python-langchain --mode emulated
pnpm --dir tools/checker run live rag/python-langchain --max-cost 0.75
```

Check the scenario results in `runs/examples/rag/python-langchain/<scenario>/capture.ndjson` or open the trace in Sentry. Expect two chat calls with a lookup between them. The tool embeds the question and the index titles, then runs a cosine-distance search. In `tool-failure`, the lookup should fail and the final call should still succeed.

## Gaps

LangChain traces the agent and tool. The OpenAI integration traces the embeddings. The app adds a span for its psycopg query, including the connection attempt.

The [ledger](sentry-manual.yaml) lists two expected failures. The [embedding spans](../../../docs/system/drafts/langchain-embedding-agent-name.md) lack the agent name, and the [failed tool](../../../docs/system/drafts/python-tool-error-type.md) has error status but no `error.type`. The [span hook](instrument.py) translates the SDK’s [old message fields](https://github.com/getsentry/sentry-python/issues/8426) so the transcript keeps a readable answer.

## Gotchas

The model sees the synthetic work order. The privacy hook removes its tool result from both the tool span and the next model input before they reach Sentry. Local `calls.json` files still contain the original model requests. Use synthetic data only.

The checker starts a fresh PostgreSQL container for each scenario. Its first run downloads the pgvector image. Emulation uses Sentry Local and a scripted model. Live checks use OpenRouter and the `rag-python-langchain` Sentry project.

## Last live run

2026-12-14 · sentry-sdk 3.1.0 · `PASS` for all three scenarios on the local working tree before commit. OpenRouter cost $0.000082. Sentry returned all 60 spans.

Open the Sentry traces for [answer](https://sentry-developer-experience.sentry.io/explore/traces/trace/c12c95215a8a472fa143e6456eb7196e/), [tool-failure](https://sentry-developer-experience.sentry.io/explore/traces/trace/59ccdf9df5ef41a78a5d5b817bee39a0/), and [public-article](https://sentry-developer-experience.sentry.io/explore/traces/trace/ecde5bdaf9864429a41eb9599cd1ee92/).

## Run it for real

Export the variables in [.env.example](.env.example) and run one of the scenario commands above. Use a PostgreSQL database with the `vector` extension enabled and permission to create temporary tables. The CLI creates a temporary table and indexes two sample titles per run. In a production app, index the documents once and reuse the index.
