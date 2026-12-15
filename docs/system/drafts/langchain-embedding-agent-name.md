# OpenAI embedding calls inside a LangChain tool lose the agent name

> **Drop.** A hosted filter for `bike-support` returned all six sampled embeddings and their costs. No report needed.

Should an embedding span inherit the agent name from the active tool span?

With sentry-sdk 3.1.0 and LangChain 1.7.0, the agent, tool and both chat spans say `bike-support`. Neither child embedding span has `gen_ai.agent.name`. This omission is visible in the outgoing envelopes. Hosted Sentry supplies the caller.

<details>
<summary>Reproduce with Sentry Local</summary>

With Docker, uv, Node 24 and pnpm installed, run these commands from the agent tracing examples repository.

```sh
(cd examples/rag/python-langchain && uv sync --frozen)
pnpm --dir tools/checker install --frozen-lockfile
pnpm --dir tools/checker run check rag/python-langchain --mode emulated --scenario answer
```

In `runs/examples/rag/python-langchain/answer/capture.ndjson`, compare the `execute_tool lookup_article` span with both `embeddings openai/text-embedding-3-small` spans. The OpenAI integration traces those calls to `embed_query` and `embed_documents`.

</details>
