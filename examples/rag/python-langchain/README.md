# Bike shop support with LangChain

[All examples](../../../README.md#choose-an-example) · [How tracing works](#how-tracing-works) · [Known gaps](#gaps)

## What it is

A rider asks "How long will the shop hold my repaired bike?" in a command-line app. A LangChain agent calls its `lookup_article` tool, which finds the nearest shop note in PostgreSQL with pgvector, and answers "17 days" from that note. In Sentry, the trace shows the retrieval inside the tool span before the answer: two embedding calls and a span for the database lookup. The note also holds a work order number, so the example shows how to keep the retrieved record out of Sentry while the question and answer stay in the trace.

[Run it locally](#driving-it) with [uv](https://docs.astral.sh/uv/) with Python 3.13 or newer, Node 24, pnpm and a running Docker engine. No accounts or keys required.

### How tracing works

[scenario.py](scenario.py) imports the [Sentry setup](instrument.py) before LangChain. `sentry-sdk` 3.1.0 then records these without extra code:

- The agent run, both model calls and the tool call, through its LangChain integration.
- Both embedding calls, through its OpenAI integration.
- Prompts and replies. The 3.x SDK records them by default.

This app adds the lines below. Each one carries a `sentry-manual:` comment naming its entry in [sentry-manual.yaml](sentry-manual.yaml).

- [scenario.py](scenario.py) wraps the run in a `cli` span (`cli-trace`) and sets a fresh conversation ID (`conversation-id`).
- [scenario.py](scenario.py) opens a `db` span named "Find nearest note" around the psycopg connection and queries (`database`). The retriever uses psycopg 3 directly, and the span also shows a failed connection.
- A `before_send_span` hook in [instrument.py](instrument.py), `prepare_span`, deletes `gen_ai.tool.call.result` and drops tool messages from the next model call's input (`private-notes`). The note shows up twice, as the tool result and again as input to the next model call, so the hook removes both.
- The same hook moves the SDK's older `gen_ai.request.messages` and `gen_ai.response.text` fields to `gen_ai.input.messages` and `gen_ai.output.messages`, so the transcript keeps a readable answer (`langchain-messages`).

To adapt the example, copy `instrument.py` and the marked lines in `scenario.py`. `LoggingIntegration` in `instrument.py` is the standard logs switch, not extra work. The demo turns the redaction off for `public-article` by reading the scenario name from `sys.argv[1]`. In your app, apply it to the tools that return private records. Some code exists only for the checks, and you can leave it out:

- The `CHECKER_EVIDENCE_FILE` block and the answer checks that raise at the end of `scenario.py`.
- The `postgresql://127.0.0.1:1/unavailable` connection string that forces the `tool-failure` outage.
- The temporary table that `ShopNotes` fills on each run. A real app indexes its documents once.

## Scenarios

Run each command from the repository root after the [setup in Driving it](#driving-it). Each plays one turn with a scripted model, a fresh pgvector database and [Sentry Local](https://cli.sentry.dev/commands/local/).

| Scenario | What it plays | Command |
| --- | --- | --- |
| `answer` | The shop will hold the bike for 17 days. The trace keeps the question and answer but omits the repair note. | `pnpm --dir tools/checker check rag/python-langchain --scenario answer` |
| `tool-failure` | The database is unreachable. The agent reports that the shop records are unavailable. | `pnpm --dir tools/checker check rag/python-langchain --scenario tool-failure` |
| `public-article` | Searches the public shop guide for opening hours. The tool result stays in the trace. | `pnpm --dir tools/checker check rag/python-langchain --scenario public-article` |

## Entry points

The command line is the only entry point. Each run starts a new conversation.

## Driving it

### Check it offline

From a fresh clone, start Docker and run these commands at the repository root.

```sh
pnpm --dir tools/checker install --frozen-lockfile
uv --directory examples/rag/python-langchain sync --frozen
pnpm --dir tools/checker run doctor rag/python-langchain
pnpm --dir tools/checker check rag/python-langchain
```

The last command runs all three scenarios. Expect `PASS` for each, including the known gaps below. The checker starts a fresh `pgvector/pgvector:pg17` container for each scenario and sets `DATABASE_URL` for it. Each scenario folder under `runs/examples/rag/python-langchain/` holds `capture.ndjson`, which is everything the SDK sent.

### What to look for in the trace

Each trace has two chat calls with the lookup between them. The tool embeds the question and the note titles, then runs a cosine-distance search.

- `answer` replies with 17 days. The tool span has no result, and the second chat call's input has no tool message. The work order `RG-9173` appears nowhere in the capture.
- `public-article` replies with the 10 am opening time. Its tool result, "The shop opens at 10 am.", stays on the tool span.
- In `tool-failure`, the "Find nearest note" span shows the failed connection and the tool span has error status. The final chat call still succeeds and says the records are unavailable.

<details>
<summary>Paid check with hosted Sentry for maintainers</summary>

This paid run sends real model requests through OpenRouter and traces to the `rag-python-langchain` project in the team's Sentry organization. It still uses a local pgvector container. The [live command](../../../docs/system/checker.md#3-live-mode) fetches its own credentials from the team's 1Password account and the signed-in Sentry CLI. You don't need it to use or adapt the example.

```sh
pnpm --dir tools/checker live rag/python-langchain --max-cost 0.03
```

Open the printed trace links.

</details>

## Gaps

- The [embedding spans](../../../docs/system/drafts/langchain-embedding-agent-name.md) lack the agent name in the outgoing data (`embedding-agent-name`). The `agent-name-on-children` check is an expected failure. Filtering by `bike-support` in hosted Sentry still returned all six sampled embeddings and their costs.
- The [failed tool](../../../docs/system/drafts/python-tool-error-type.md) has error status but no `error.type` (`no-tool-error-type`). The `failed-tool-is-error` check is an expected failure.
- The [span hook](instrument.py) translates the SDK's [old message fields](https://github.com/getsentry/sentry-python/issues/8426) so the transcript keeps a readable answer (`langchain-messages`).

[sentry-manual.yaml](sentry-manual.yaml) lists every check and workaround with its reason.

## Gotchas

The model sees the synthetic work order. The privacy hook removes its tool result from both the tool span and the next model input before they reach Sentry. Local `calls.json` files still contain the original model requests. Use synthetic data only.

The first run downloads the pgvector image. The offline check uses Sentry Local and a scripted model.

## Last live run

An independent run on 2026-12-15 UTC at [`24991b7`](https://github.com/getsentry/sentry-agent-tracing-examples/commit/24991b76c557b87368e2a9ff1203c4ffb1b8b595) with `sentry-sdk` 3.1.0 returned **PASS+NOTES**, which means it passed with the known gaps noted. Sentry stored all 60 captured spans. OpenRouter charged $0.000083.

- [answer](https://sentry-developer-experience.sentry.io/explore/traces/trace/fcfbb6485158474687c9a70544e07359/) (20 spans)
- [tool-failure](https://sentry-developer-experience.sentry.io/explore/traces/trace/1871f0a2eddb43fa944597d9bc55d18e/) (20 spans)
- [public-article](https://sentry-developer-experience.sentry.io/explore/traces/trace/84c597d4e70244ceacca057cd0e56a7f/) (20 spans)

## Run it for real

Export the variables in [.env.example](.env.example): `SENTRY_DSN`, `OPENROUTER_API_KEY`, `DATABASE_URL` and the optional `MODEL_BASE_URL`. Point `DATABASE_URL` at a PostgreSQL database with the `vector` extension enabled and permission to create temporary tables. These runs make paid model calls. After the install above, run one scenario from `examples/rag/python-langchain`.

```sh
cd examples/rag/python-langchain
uv run --no-sync python scenario.py answer
uv run --no-sync python scenario.py tool-failure
uv run --no-sync python scenario.py public-article
```

The CLI creates a temporary table and indexes two sample titles per run. In a production app, index the documents once and reuse the index.
