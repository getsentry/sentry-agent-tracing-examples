# Bike shop support with Neuron AI

[All examples](../../../README.md#choose-an-example) · [How tracing works](#how-tracing-works) · [Known gaps](#gaps)

## What it is

A rider asks "How long will the shop hold my repaired bike?" in a command-line app. A Neuron AI agent calls its `lookupArticle` tool, which finds the nearest shop note in PostgreSQL with pgvector, and answers "17 days" from that note. The PHP SDK has no AI integration, so this example builds the whole trace from Neuron's events: the agent, model calls, the tool, embeddings and the database lookup. It also shows a rider who opts out of tracking, whose run still gets an answer but sends nothing to Sentry.

[Run it locally](#driving-it) with PHP 8.4 with PDO PostgreSQL, Composer, Node 24, pnpm and a running Docker engine. No accounts or keys required.

### How tracing works

`sentry/sentry` 4.40.0 records no AI spans on its own. Neuron emits an event when each model call and tool call starts and stops. The `ShopTrace` helper in [instrument.php](instrument.php) listens to those events and creates every span. Each piece carries a `sentry-manual:` comment naming its entry in [sentry-manual.yaml](sentry-manual.yaml).

- `ShopTrace::run` starts a `cli.command` transaction and an `invoke_agent bike-support` span (`cli-trace`, `neuron-spans`).
- Chat and tool spans start and finish on Neuron's `InferenceStart`, `InferenceStop`, `ToolCalling` and `ToolCalled` events. A chat span gets the model and token counts. A tool span that returns an error gets `error.type` set to `tool_error` (`neuron-spans`).
- `ShopTrace::embed` wraps each embeddings request and reads token counts from the provider response, because Neuron returns only the vectors (`neuron-spans`). [scenario.php](scenario.php) routes those requests through it in `ShopClient`.
- `ShopTrace::search` opens a `db` span named "Find nearest note" around the pgvector lookup (`database`).
- Each agent, chat, tool and embeddings span carries the Neuron thread ID as `gen_ai.conversation.id` (`conversation-id`) and a SHA-256 hash of the rider ID as `user.id` (`opt-out`). The same hash is the Sentry user on the scope.

The helper records content only where it chooses to. The first chat span gets the rider's question as input, and a chat span with a text reply gets that reply as output. The retrieved note is never written to a span.

For an opted-out rider, the constructor sets the DSN to `false` and the trace sampler to 0 (`opt-out`). A sampler alone controls only spans, so turning off delivery keeps errors and logs out too.

To adapt the example, copy `instrument.php` and call `new ShopTrace(...)` and `$trace->run(...)` as [scenario.php](scenario.php) does. Some code exists only for the checks, and you can leave it out:

- The `CHECKER_EVIDENCE_FILE` block and the answer checks that throw at the end of `scenario.php`.
- The `postgresql://127.0.0.1:1/unavailable` connection string that forces the `tool-failure` outage.
- The temporary table that `LookupArticle` fills on each run. A real app indexes its documents once.

## Scenarios

Run each command from the repository root after the [setup in Driving it](#driving-it). Each plays one turn with a scripted model, a fresh pgvector database and [Sentry Local](https://cli.sentry.dev/commands/local/).

| Scenario | What it plays | Command |
| --- | --- | --- |
| `answer` | The shop will hold the bike for 17 days. A pseudonymous rider ID appears on the trace. | `pnpm --dir tools/checker check rag/php-neuron --scenario answer` |
| `tool-failure` | The database is unreachable. The agent reports that the shop records are unavailable. | `pnpm --dir tools/checker check rag/php-neuron --scenario tool-failure` |
| `opted-out` | The same question still gets an answer, but Sentry receives no trace. | `pnpm --dir tools/checker check rag/php-neuron --scenario opted-out` |

## Entry points

The command line is the only entry point. Each run starts a new conversation.

## Driving it

### Check it offline

From a fresh clone, start Docker and run these commands at the repository root.

```sh
pnpm --dir tools/checker install --frozen-lockfile
composer --working-dir=examples/rag/php-neuron install
pnpm --dir tools/checker run doctor rag/php-neuron
pnpm --dir tools/checker check rag/php-neuron
```

The last command runs all three scenarios. Expect `PASS` for each. The checker starts a fresh `pgvector/pgvector:pg17` container for each scenario and sets `DATABASE_URL` for it. Each scenario folder under `runs/examples/rag/php-neuron/` holds `capture.ndjson`, which is everything the SDK sent.

### What to look for in the trace

The `answer` and `tool-failure` traces have two chat calls with the lookup between them. The tool embeds the question and the note titles, then runs a cosine-distance search.

- `answer` replies with 17 days. The trace carries the hashed rider ID, and the plain ID `rider-3329` appears nowhere in the capture.
- In `tool-failure`, the "Find nearest note" span and the tool span fail. The final chat call still succeeds and says the records are unavailable.
- `opted-out` still prints an answer, and the capture holds no spans, errors or logs.

<details>
<summary>Paid check with hosted Sentry for maintainers</summary>

This paid run sends real model requests through OpenRouter and traces to the `rag-php-neuron` project in the team's Sentry organization. It still uses a local pgvector container. The [live command](../../../docs/system/checker.md#3-live-mode) fetches its own credentials from the team's 1Password account and the signed-in Sentry CLI. You don't need it to use or adapt the example.

```sh
pnpm --dir tools/checker live rag/php-neuron --max-cost 0.03
```

Open the printed trace links.

</details>

## Gaps

This example has no expected failures. All required checks pass with the [manual instrumentation](instrument.php). The PHP SDK has no automatic Neuron integration (`neuron-spans`). See the [proposal](../../../docs/system/drafts/php-neuron-tracing.md) and [sentry-manual.yaml](sentry-manual.yaml).

## Gotchas

Opting out turns off delivery to Sentry for the whole command, including errors and logs. Model requests still go to OpenRouter in a live run. The sample hashes a synthetic rider ID. For real accounts with predictable IDs, use a keyed hash.

The first run downloads the pgvector image. The examples use synthetic records only. The offline check uses Sentry Local and a scripted model.

## Last live run

An independent run on 2026-12-15 UTC at [`24991b7`](https://github.com/getsentry/sentry-agent-tracing-examples/commit/24991b76c557b87368e2a9ff1203c4ffb1b8b595) with `sentry/sentry` 4.40.0 returned **PASS**. Sentry stored all 16 captured spans. OpenRouter charged $0.000089.

- [answer](https://sentry-developer-experience.sentry.io/explore/traces/trace/b657a19493cc4988b6b9e00adf7f2df8/) (8 spans)
- [tool-failure](https://sentry-developer-experience.sentry.io/explore/traces/trace/6ab8e0cb6fbf4f058233fbba9660b91c/) (8 spans)
- `opted-out` made four model requests and sent no spans, errors or logs.

## Run it for real

Export the variables in [.env.example](.env.example): `SENTRY_DSN`, `OPENROUTER_API_KEY`, `DATABASE_URL` and the optional `MODEL_BASE_URL`. Point `DATABASE_URL` at a PostgreSQL database with the `vector` extension enabled and permission to create temporary tables. These runs make paid model calls. After the install above, run one scenario from `examples/rag/php-neuron`.

```sh
cd examples/rag/php-neuron
php scenario.php answer
php scenario.php tool-failure
php scenario.php opted-out
```

The CLI creates a temporary table and indexes two sample titles per run. In a production app, index the documents once and reuse the index.
