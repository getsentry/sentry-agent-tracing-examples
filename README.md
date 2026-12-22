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

A **trace** connects the steps behind one answer. Each timed step, such as a call to a tool, is a **span**. Look for these results. `PASS (2 scenarios)` means both exercises ran without a new failure. The [reference checks](tools/checker/README.md#reading-a-run) show what the trace proved.

| Scenario | What to look for |
| --- | --- |
| `call-tools` | The agent calls `getOrder` and then `trackPackage`. Look for `server-in-client-trace` to see whether the server handled both calls in the agent's trace. |
| `tool-failure` | The order is missing. The agent stops after `getOrder`. Look for `mcp-tool-error` to see whether both sides reported the failure. |
| Both | `seeded-values-absent` checks that neither test key appears anywhere in the captured data. |

[Inspect the captured trace](tools/checker/README.md#reading-a-run) to see what left the app. A local run can’t tell you what Sentry stored or displayed.

## Choose an example

Pick the task first. The middle column shows what you get after installing and enabling the integration. The last column shows what the example adds. Follow the link for the setup, code and a failure you can reproduce. Every example except Board has a local check with scripted replies.

### Answer a follow-up question about an order

| Example | Recorded automatically | What the app adds |
| --- | --- | --- |
| [Next.js and AI SDK](examples/chat/js-ai-sdk/) | HTTP, SQLite, agent, model and tools | Chat and agent IDs, stream errors and payment tracing |
| [Python and Pydantic AI](examples/chat/python-pydantic-ai/) | FastAPI request, agent, model and tools | Passes the same chat ID to Pydantic AI and Sentry |
| [Laravel AI](examples/chat/laravel-ai/) | Request, stored conversation ID, agent, model and tools | Removes message and tool content for customers who opt out |
| [Go and Anthropic](examples/chat/go-anthropic/) | Anthropic's tool runner emits agent, model and tool spans | HTTP request, chat ID, database lookup and provider errors |
| [Mistral in a TypeScript terminal](mistral-support/) | Sentry traces Mistral model calls | Conversation ID, optional agent and order lookup spans |

### Route a billing email or decline an unrelated request

Sentry employees can [run the JavaScript example in the browser](https://agent-demos.sentry.new/ticket-router/) and open its trace. [How the demo is hosted](demos/).

| Example | Recorded automatically | What the app adds |
| --- | --- | --- |
| [JavaScript and AI SDK Decide](examples/classifier/js-ai-sdk-decide/) | Fastify request, routing, agent and scoring | Ticket ID and a name for each team |
| [Python and TypeSafe](examples/classifier/python-typesafe/) | FastAPI and Pydantic AI | Enables TypeSafe for routing and scoring, masks personal data |
| [Laravel AI Classify](examples/classifier/laravel-ai-classify/) | Classification, selected agent and scoring | Groups calls by ticket and excludes request bodies |

### Find a bike shop's pickup deadline in its repair notes

These examples use PostgreSQL with pgvector and need Docker. The same note can appear in a tool result and again in the next model request.

| Example | Recorded automatically | What the app adds |
| --- | --- | --- |
| [JavaScript and AI SDK](examples/rag/js-ai-sdk-rag/) | Agent, tools, model, embeddings and PostgreSQL | Removes both copies of the private note |
| [Python and LangChain](examples/rag/python-langchain/) | Agent, tools, model and embeddings | Traces the database lookup and removes the note |
| [PHP and Neuron AI](examples/rag/php-neuron/) | Neuron emits events when calls start and finish | Turns events into spans and honors opt-outs |

### Follow a shipment lookup across an MCP client and server

| Example | Recorded automatically | What the app adds |
| --- | --- | --- |
| [JavaScript client and server](examples/mcp/js-mcp-sdk/) | AI SDK client calls and MCP server spans | Limits trace headers, hides the key and marks client tool errors |
| [Python and FastMCP](examples/mcp/python-fastmcp/) | OpenAI Agents client and FastMCP server spans | Hides the key and marks failures on both sides of an HTTP 200 |
| [Go server](examples/mcp/go-mcp-sdk/) or [Rust server](examples/mcp/rust-rmcp/) | The shared JavaScript client records agent, model and tool calls | Server handlers continue the client trace and record tool failures |

### Several agents or processes

| Task | Recorded automatically | What the app adds |
| --- | --- | --- |
| [Plan a party with Mastra](examples/multi-agent/js-mastra/) | The planner calls venue and catering agents as tools | One event ID shared by all three agents |
| [Plan a trip with OpenAI Agents](examples/multi-agent/python-openai-agents/) | Flight and hotel agents take over in turn | Trip ID, hashed user ID and opt-outs |
| [Split work across Vercel Board processes](examples/multi-agent/js-board/) **Paid model required** | Agent, model and tools inside each process | Carries trace headers on tasks between processes |
| [Suggest lunch in Slack with Eve](examples/channel-bot/js-eve/) | Thread sessions, steps, tools and model calls | Keeps DM text out of the trace, including a second model's calorie estimate |
| [Review a pull request with Flue](examples/background/js-flue/) | Lead, parallel reviewers, models and tools once registered | Registers the integration and links work to the pull request |
| [Fix a reported bug with pi-durable](examples/coding-factory/js-pi-durable/) | Cloudflare requests, agent runs and tool calls once configured | Links the webhook, investigation, fix and review across restarts |

### Background jobs

| Task | Recorded automatically | What the app adds |
| --- | --- | --- |
| [Queue stock reports in Laravel](examples/background/laravel-ai-queue/) | Job, agent, model and tools | Groups by job UUID and finishes failed tool spans |
| [Check inventory with Google ADK in Go](examples/background/go-adk/) | ADK emits OpenTelemetry spans for the agent, model and tools | One trace per job, session ID and content control |
| [Locate stock with Rig in Rust](examples/background/rust-rig/) | Rig emits model and tool spans | Job and agent spans, provider failures and redaction |
| [Audit parcels in plain PHP](examples/background/php-openai/) | No automatic AI spans | Wraps the job, agent, model and lookup in spans |

## How tracing works

When adapting an example, read **How tracing works** and **Driving it** together. Keep your sampling and privacy settings. Copy only the pieces your app needs.

If you use a coding agent, try this request.\n\n> Use the [JavaScript shipping example](examples/mcp/js-mcp-sdk/) to trace one lookup across our client and server. First check which spans we already get. Try a missing order too. Use a fake key and verify it never appears in the capture. Keep the checks local.

## Read the results

A local run shows what left the app. A [live check](tools/checker/README.md#reading-a-run) also queries hosted Sentry. Open the page to confirm what someone can actually see. For a missing order, can you find the failed lookup and confirm the agent stopped before contacting the carrier?

[Trace missing a step?](tools/checker/README.md#where-did-the-data-disappear) · [Privacy settings](docs/system/privacy.md) · [Adding an example](AGENTS.md#change-this-repository)

## Dashboards

The [spend dashboard script](dashboards/llm-spend-per-user.sh) uses the [Sentry CLI](https://docs.sentry.io/cli/) to create a dashboard and two spend alerts in a real project. Review its settings before running it.
