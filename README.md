# Sentry Agent Tracing Examples

Run an AI agent, inspect what the app sent to Sentry and check the trace against the work the agent actually did. Each example is a standalone app with its own dependencies, scenarios and links to real traces. Start with a familiar stack or compare the same task across languages.

## Choose an example

| What the agent does | JavaScript | Python | PHP and Laravel | Go | Rust |
| --- | --- | --- | --- | --- | --- |
| Answer follow-up questions about a store order | [AI SDK and Next.js](examples/chat/js-ai-sdk/) | [Pydantic AI](examples/chat/python-pydantic-ai/) | [Laravel AI](examples/chat/laravel-ai/) | [Anthropic tool runner](examples/chat/go-anthropic/) |  |
| Classify an email, route it and score the answer | [AI SDK Decide](examples/classifier/js-ai-sdk-decide/) | [TypeSafe](examples/classifier/python-typesafe/) | [Laravel AI Classify](examples/classifier/laravel-ai-classify/) |  |  |
| Hand work to another agent | [Mastra](examples/multi-agent/js-mastra/) or [Vercel Board across processes](examples/multi-agent/js-board/) | [OpenAI Agents](examples/multi-agent/python-openai-agents/) | |  |  |
| Find a repair policy in PostgreSQL with pgvector | [AI SDK](examples/rag/js-ai-sdk-rag/) | [LangChain](examples/rag/python-langchain/) | [Neuron AI](examples/rag/php-neuron/) |  |  |
| Track a shipment through a local MCP server | [AI SDK and MCP SDK](examples/mcp/js-mcp-sdk/) | [OpenAI Agents and FastMCP](examples/mcp/python-fastmcp/) | | [Go MCP SDK](examples/mcp/go-mcp-sdk/) | [rmcp](examples/mcp/rust-rmcp/) |
| Run a background job | [Flue code review](examples/background/js-flue/) | | [Laravel stock queue](examples/background/laravel-ai-queue/) or [plain PHP parcel audit](examples/background/php-openai/) | [ADK stock check](examples/background/go-adk/) | [Rig dispatch](examples/background/rust-rig/) |
| Plan a meal in a Slack thread | [Eve](examples/channel-bot/js-eve/) | | |  |  |

The [software factory](examples/coding-factory/js-pi-durable/) is a separate work in progress. It uses Sentry issues to start coding tasks. The [Mistral support agent](mistral-support/) stays at the path used by the Mistral cookbook. Its [own workflow](.github/workflows/mistral-support.yml) runs the shared checks.

## How tracing works

Each example separates **automatic spans**, **app code** and **delivery**. For instance, [Anthropic’s Go tool runner](examples/chat/go-anthropic/README.md#how-tracing-works) creates its own agent, model and tool spans. The [plain PHP worker](examples/background/php-openai/README.md#how-tracing-works) creates all three in application code.

The [checker](tools/checker/README.md#where-the-traces-go) captures Sentry SDK envelopes with Sentry Local and OpenTelemetry spans with a local OTLP receiver during offline checks. Live checks forward the data to hosted Sentry and query what it stored.

[Troubleshoot a trace](tools/checker/outcomes.md) if a conversation shows an extra question, a reply is blank or you can’t find a log.

## Run a check without credentials

With Node 24 and pnpm, run these commands from the repository root. The agent uses a real client and server on your machine. The model replies are scripted and the SDK sends its data to [Sentry Local](https://cli.sentry.dev/commands/local/).

```sh
pnpm --dir tools/checker install --frozen-lockfile
pnpm --dir examples/mcp/js-mcp-sdk install --frozen-lockfile
pnpm --dir tools/checker run check mcp/js-mcp-sdk
```

Expect two passing scenarios. One tracks a parcel, the other handles a missing order. Open `runs/examples/mcp/js-mcp-sdk/summary.json` to see whether each tool call reached the server in the same trace, failures are marked and the private lookup key stayed out of the capture.

## Read the results

- **A pass can include known SDK gaps.** Each README lists expected failures and [the ledger](docs/system/ledger-table.md) explains where the app adds instrumentation. The [coverage notes](docs/sentry-coverage.md) distinguish automatic traces, errors and logs from app code.
- **Privacy checks use synthetic data.** The [seven patterns](docs/system/privacy.md) include withholding private Slack messages, masking customer details, hiding retrieved documents and dropping telemetry for opted-out users.
- **Live checks cost money.** They call OpenRouter and query hosted Sentry to confirm what was stored. Slack and GitHub stay simulated for the examples in the table. Retrieval needs Docker. Board runs by hand with its own local database. See [how the checks work](tools/checker/README.md).
- **To add an example**, follow [the guide](docs/system/README.md#adding-a-cell). The [trace requirements](docs/system/contracts.md) describe each agent type and the [roadmap](docs/examples-prd.md) explains the choices.

## Dashboards

[Build a spend dashboard and two alerts](dashboards/llm-spend-per-user.sh) with the [Sentry CLI](https://docs.sentry.io/cli/).

```sh
./dashboards/llm-spend-per-user.sh <org-slug> <project-slug>
```
