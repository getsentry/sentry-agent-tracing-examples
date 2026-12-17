# Trace AI agents with Sentry

"Where is my package?" An agent looks up the order, checks the carrier and replies "The package is at the Toronto sorting centre." If the order lookup fails, can you see which service failed? Did the customer's private lookup key end up in the trace?

[Try that example locally](#run-a-check-without-credentials) or [choose one of 25 apps](#choose-an-example) by task and language. Each guide links to the code that sets up tracing, shows what to look for and explains what the app adds to the SDK.

## Run a check without credentials

Use Node.js 24 or later and [pnpm](https://pnpm.io/). Run these commands from the repository root.

```sh
pnpm --dir tools/checker install --frozen-lockfile
pnpm --dir examples/mcp/js-mcp-sdk install --frozen-lockfile
pnpm --dir tools/checker check mcp/js-mcp-sdk
```

The [JavaScript agent](examples/mcp/js-mcp-sdk/client.ts) calls a [local order service](examples/mcp/js-mcp-sdk/scenario.ts) using the Model Context Protocol (MCP). The model replies are scripted. Both processes send data to [Sentry Local](https://cli.sentry.dev/commands/local/). No model bill, Docker or Sentry account required.

A **trace** connects the steps behind one answer. Each timed step, such as a call to a tool, is a **span**. Look for `PASS (2 scenarios)` and these rows in the terminal.

| Scenario | What to look for |
| --- | --- |
| `call-tools` | The agent calls `getOrder` and then `trackPackage`. Look for `server-in-client-trace` to see whether the server handled both calls in the agent's trace. |
| `tool-failure` | The order is missing. The agent stops after `getOrder`. Look for `mcp-tool-error` to see whether both sides reported the failure. |
| Both | `seeded-values-absent` checks that neither test key appears anywhere in the captured data. |

In each scenario, two checks say `expected-fail` because the SDK leaves out the [agent name](examples/mcp/js-mcp-sdk/README.md#gaps). A pass allows those specific gaps. The [checker guide](tools/checker/README.md#reading-a-run) explains how to inspect the data and what a local check can prove.

## Choose an example

All examples except Vercel Board have a local check with scripted model replies. Follow **Driving it** in the guide you choose. For an existing app, jump to **How tracing works**.

| What do you want to trace? | Examples |
| --- | --- |
| A customer asks about an order, then follows up in the same chat | [Next.js and AI SDK](examples/chat/js-ai-sdk/), [Python and Pydantic AI](examples/chat/python-pydantic-ai/), [Laravel AI](examples/chat/laravel-ai/), [Go and Anthropic](examples/chat/go-anthropic/), [Mistral in a TypeScript terminal app](mistral-support/) |
| A store routes a billing email to the right team and ignores unrelated mail | [JavaScript and AI SDK Decide](examples/classifier/js-ai-sdk-decide/), [Python and TypeSafe](examples/classifier/python-typesafe/), [Laravel AI Classify](examples/classifier/laravel-ai-classify/) |
| A rider asks how long the shop will keep a repaired bike. The agent searches shop notes in PostgreSQL with pgvector. Requires Docker. | [JavaScript and AI SDK](examples/rag/js-ai-sdk-rag/), [Python and LangChain](examples/rag/python-langchain/), [PHP and Neuron AI](examples/rag/php-neuron/) |
| A shipping agent calls an MCP server over HTTP | [JavaScript client and server](examples/mcp/js-mcp-sdk/), [Python with OpenAI Agents and FastMCP](examples/mcp/python-fastmcp/), JavaScript client with a [Go server](examples/mcp/go-mcp-sdk/) or [Rust rmcp server](examples/mcp/rust-rmcp/) |
| A Slack bot suggests lunch and asks a second model to estimate calories. Direct message text stays out of the trace. | [JavaScript and Eve](examples/channel-bot/js-eve/) |

### Several agents or processes

| What happens | Example |
| --- | --- |
| A planner calls venue and catering agents, then answers the customer itself | [Mastra in TypeScript](examples/multi-agent/js-mastra/) |
| A travel planner hands a trip to a flight agent, then a hotel agent takes over | [OpenAI Agents in Python](examples/multi-agent/python-openai-agents/) |
| Venue and catering workers pick up tasks in separate processes | [Vercel Board in TypeScript](examples/multi-agent/js-board/) **Paid model required** |
| A GitHub pull request triggers parallel reviews for correctness and style | [Flue in TypeScript](examples/background/js-flue/) |
| A Sentry issue starts a coding task. Agents investigate, fix and review it before opening a draft pull request. | [pi-durable on Cloudflare in TypeScript](examples/coding-factory/js-pi-durable/) (in progress) |

### Background jobs

Each job needs its own trace, even when one worker handles several jobs. Compare a [queued Laravel stock report](examples/background/laravel-ai-queue/), a [Go ADK inventory check](examples/background/go-adk/), a [Rust Rig warehouse lookup](examples/background/rust-rig/) and a [plain PHP parcel audit](examples/background/php-openai/).

## How tracing works

The [Go order app](examples/chat/go-anthropic/README.md#how-tracing-works) gets agent, model and tool spans from Anthropic's library. The [plain PHP worker](examples/background/php-openai/README.md#how-tracing-works) creates all three itself. Check which work your library already does before copying either approach.

If you're asking a coding agent to adapt an example, give it the guide for your stack and a concrete result to verify. Here is a prompt for the shipping example.

> Follow the [JavaScript MCP example](examples/mcp/js-mcp-sdk/). Find where our client and server start. Show me which spans the SDK already creates. Add what's missing so I can follow one lookup across both processes. Try a missing order too. Use a fake key and verify that it never appears in the captured data. Keep the checks local.

## Read the results

[Compare traces, errors and logs across examples](docs/sentry-coverage.md) or use the guide for a specific app.

- **Privacy.** Decide [what to keep out](docs/system/privacy.md) before you enable message recording. Some demos record full prompts and sample every trace.
- **Hosted Sentry.** [Live checks](tools/checker/README.md) use paid model calls and query stored data. If you see an extra question, a blank reply or a missing log, [follow the evidence](tools/checker/outcomes.md).
- **Contributing.** [Add an example](docs/system/README.md#adding-a-cell), [look up the checks for a task](docs/system/contracts.md) or [compare manual instrumentation](docs/system/ledger-table.md).

## Dashboards

The [spend dashboard script](dashboards/llm-spend-per-user.sh) uses the [Sentry CLI](https://docs.sentry.io/cli/) to create a dashboard and two spend alerts in a real project. Review its settings before running it.
