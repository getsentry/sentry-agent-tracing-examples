# Bike shop support with Neuron AI

## What it is

A rider asks how long the shop will keep a repaired bike. This Neuron AI agent uses a tool to find the nearest note in PostgreSQL with pgvector, then answers from the note.

## Scenarios

| Command | What to expect |
| --- | --- |
| `php scenario.php answer` | The shop will hold the bike for 17 days. A pseudonymous rider ID appears on the trace. |
| `php scenario.php tool-failure` | The database is unreachable. The agent reports that the shop records are unavailable. |
| `php scenario.php opted-out` | The same question still gets an answer, but Sentry receives no trace. |

## Entry points

The command line is the only entry point. Each run starts a new conversation.

## Driving it

Install PHP 8.4 with PDO PostgreSQL and Composer. From this directory run `composer install`. The checker needs Node 24, pnpm and a running Docker engine. Run the following commands from the repository root.

```sh
pnpm --dir tools/checker install --frozen-lockfile
pnpm --dir tools/checker run doctor rag/php-neuron
pnpm --dir tools/checker run check rag/php-neuron --mode emulated
pnpm --dir tools/checker run live rag/php-neuron --max-cost 0.75
```

Check the scenario results in `runs/examples/rag/php-neuron/<scenario>/capture.ndjson` or open the trace in Sentry. Expect two chat calls with a lookup between them. The tool embeds the question and the index titles, then runs a cosine-distance search. In `tool-failure`, the lookup should fail and the final call should still succeed.

## Gaps

Neuron emits chat and tool events. The app turns those events into spans and reads embedding token counts from the provider response.

All required checks pass with the [manual instrumentation](instrument.php). The PHP SDK has no automatic Neuron integration. See the [proposal](../../../docs/system/drafts/php-neuron-tracing.md) and [ledger](sentry-manual.yaml).

## Gotchas

Opting out disables delivery to Sentry for the whole command, including errors and logs. Model requests still go to OpenRouter in a live run. The sample hashes a synthetic rider ID. For real accounts with predictable IDs, use a keyed hash.

The checker starts a fresh PostgreSQL container for each scenario. Its first run downloads the pgvector image. The examples use synthetic records only. Emulation uses Sentry Local and a scripted model. Live checks use OpenRouter and the `rag-php-neuron` Sentry project.

## Last live run

2026-12-14 · sentry/sentry 4.40.0 · `PASS` for all three scenarios on the local working tree before commit. OpenRouter cost $0.000089. Sentry returned all 16 spans.

Open the Sentry traces for [answer](https://sentry-developer-experience.sentry.io/explore/traces/trace/890453587ba242dd945b673b04eb50aa/) and [tool-failure](https://sentry-developer-experience.sentry.io/explore/traces/trace/013a965b162340c991c1d985d6909d96/). The opted-out run made four model requests and sent no spans, errors or logs.

## Run it for real

Export the variables in [.env.example](.env.example) and run one of the scenario commands above. Use a PostgreSQL database with the `vector` extension enabled and permission to create temporary tables. The CLI creates a temporary table and indexes two sample titles per run. In a production app, index the documents once and reuse the index.
