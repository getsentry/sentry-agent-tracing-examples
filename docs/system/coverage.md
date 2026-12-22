# Coverage: what the cells use, and what comes next

**Status:** draft, 2026-12-05. Download numbers come from [`../research/2026-12-05/adoption.md`](../research/2026-12-05/adoption.md):

- npm: last month, 2026-11-04 to 2026-12-03
- PyPI: last 30 days
- Packagist: monthly installs
- crates.io: last 90 days
- Go has no download counts, so Go rows show the number of modules that import the package on pkg.go.dev

Re-fetch the numbers before changing the matrix. Some packages count installs pulled in by other packages; those are flagged.

## Services every cell uses

| Service | Used for | Why this one |
| --- | --- | --- |
| [OpenRouter](https://openrouter.ai) | Real model calls in live runs, for every cell | One key for every model and every wire format the cells need: Chat Completions, Responses, Anthropic Messages, embeddings, decisions. Returns token usage and cost on every call. Live runs send `provider: { data_collection: "deny" }`. |
| [Vercel AI Gateway](https://vercel.com/docs/ai-gateway) | Only the OpenAI-shaped `decisions.create` call in `classifier/js-ai-sdk-decide`, if that cell uses it | OpenRouter does not serve `/v1/decisions`. |
| [emulate](https://github.com/vercel-labs/emulate) 0.15.0 | Model APIs, Slack and GitHub in CI; Slack and GitHub in live runs too | See [`checker.md`](checker.md). |
| A real Sentry project | Live runs | The receiver relays to it, so a person can look at the result in the product. |
| Postgres with pgvector | `rag` cells | Runs in Docker. pgvector is as used as Pinecone and Qdrant on npm (4.6M vs 4.8M and 4.1M a month) and needs no account. No vector store gets Sentry spans either way. |
| Slack | `channel-bot/js-eve` install checks and "run it for real" | emulate's Slack in CI and live runs. |
| GitHub | `background/js-flue` install checks and "run it for real" | emulate's GitHub in CI and live runs. |
| [Vercel Board](https://vercel.com/blog/introducing-vercel-board) | `multi-agent/js-board` | Experimental since 2026-11-18. Live-only. |

## Frameworks per cell

| Cell | Library | Use | Sentry support (version checked) |
| --- | --- | --- | --- |
| `chat/js-ai-sdk` | `ai` (Vercel AI SDK) 7.1.16 | 200.5M/month | Automatic (`@sentry/nextjs` 11.29.0) |
| `multi-agent/js-mastra` | `@mastra/core` 1.91.0 | 15.4M/month | Automatic |
| `multi-agent/js-board` | `ai` + Board JS SDK | see above | AI SDK automatic; Board none |
| `background/js-flue` | `@flue/runtime` 2.3.1 | 2.4M/month | Opt-in `createFlueInstrumentation` |
| `channel-bot/js-eve` | `eve` 1.21.0 | 9.4M/month | Opt-in `eveInstrumentation` |
| `rag/js-ai-sdk-rag` | `ai` + `pgvector` | 200.5M + 4.6M | AI SDK automatic; no retrieval span |
| `mcp/js-mcp-sdk` | `@modelcontextprotocol/sdk` 1.32.3 | 392.7M/month, mostly pulled in by other packages | Server side automatic; client side none |
| `classifier/js-ai-sdk-decide` | `ai` `experimental_decide` | as above | Automatic since 11.18.0 |
| `chat/python-pydantic-ai` | `pydantic-ai` 2.79.0 | 6.8M/30 days (38.8M for `pydantic-ai-slim`, which others pull in) | Automatic (`sentry-sdk` 3.0.2) |
| `multi-agent/python-openai-agents` | `openai-agents` 0.26.2 | 20.4M | Automatic |
| `rag/python-langchain` | `langchain` 1.5.2 | 157.1M | Automatic |
| `mcp/python-fastmcp` | `fastmcp` 4.2.7 + `mcp` | 97.6M | Server side automatic; client none |
| `classifier/python-typesafe` | `typesafe-sdk` 0.7.6 | 9.8M (unexplained high count; check) | Opt-in `TypeSafeIntegration` |
| `chat/laravel-ai`, `background/laravel-ai-queue`, `classifier/laravel-ai-classify` | `laravel/ai` v1.5.0 | 4.2M/month | Automatic since sentry-laravel 4.27.0 |
| `background/php-openai` | `openai-php/client` v0.22.0 | 3.4M/month | None |
| `rag/php-neuron` | `neuron-core/neuron-ai` 4.1.31 | 0.3M/month | None |
| `chat/go-anthropic` | `anthropic-sdk-go` v2.18.0 | 1,034 importers (v1) | Native OpenTelemetry, sent through `sentryotlp` |
| `background/go-adk` | `google.golang.org/adk/v2` v2.9.0 | 163 importers (v1 + v2) | Native OpenTelemetry |
| `mcp/go-mcp-sdk` | `modelcontextprotocol/go-sdk` v1.9.0 | 3,599 importers | None |
| `background/rust-rig` | `rig-core` 0.47.2 | 2.5M/90 days | Native `gen_ai` spans, sent as OTLP |
| `mcp/rust-rmcp` | `rmcp` 3.12.1 | 35.0M/90 days | None |

Every pick is the most-used library in its slot, or the most-used one Sentry instruments. Two notes:

- Go's `mark3labs/mcp-go` has more stars than the official SDK (9,285 vs 5,437) but fewer importers (3,102 vs 3,599). The official SDK stays.
- Rust's `async-openai` has more downloads than `rig-core` (4.0M vs 2.5M in 90 days), but it emits no spans. It is listed below as the Rust raw-client cell.

## Cells to add next, by adoption

Ranked by real use (after removing installs pulled in by other packages) and by how big the Sentry gap is. A missing integration ranks higher, because the cell becomes the acceptance target for it.

| # | Cell | Library and use | Sentry today | What the cell shows |
| --- | --- | --- | --- | --- |
| 1 | `background/js-claude-agent-sdk`, `background/python-claude-agent-sdk` | `@anthropic-ai/claude-agent-sdk` 85.8M/month; `claude-agent-sdk` 41.8M/30 days | None in either SDK. JS [#19273](https://github.com/getsentry/sentry-javascript/issues/19273) open; [PR #17844](https://github.com/getsentry/sentry-javascript/pull/17844) closed unmerged | The biggest uninstrumented agent SDK |
| 2 | `multi-agent/js-openai-agents` | `@openai/agents` 10.1M/month | None in JS ([#16963](https://github.com/getsentry/sentry-javascript/issues/16963), open since 2025-07-11) | The same framework with and without an integration, next to the Python cell |
| 3 | `multi-agent/python-langgraph`, `multi-agent/js-langgraph` | `langgraph` 62.3M; `@langchain/langgraph` 21.8M | Automatic in both | The most-used Python agent framework, with no cell of its own yet. Python LangGraph + `slack-bolt` could also fill the empty Python `channel-bot` cell. |
| 4 | `background/python-strands` | `strands-agents` 38.7M (probably inflated by AWS tooling) | None; emits OpenTelemetry | An OTel-native framework sent to Sentry from Python, like `go-adk` |
| 5 | `multi-agent/python-adk` | `google-adk` 11.6M | None; emits OpenTelemetry | The same framework as `go-adk`, in a second language |
| 6 | `mcp/laravel-mcp` | `laravel/mcp` 13.8M/month, about 2.4M outside `laravel/boost` | None | Fills the empty Laravel `mcp` cell; `laravel/ai` can call it, so both ends are in one app |
| 7 | `mcp/php-mcp-sdk` | `mcp/sdk` 2.6M/month | None | Fills the empty plain PHP `mcp` cell |
| 8 | `multi-agent/python-crewai` | `crewai` 2.5M, but 61.5k stars and 19.7k dependent repos | None | Popular by every measure except downloads |
| 9 | `chat/rust-async-openai`, `chat/go-openai` | `async-openai` 4.0M/90 days; `openai-go` about 1,300 importers | None; no spans at all | The raw-client gap in two more languages |
| 10 | `chat/rust-anthropic` | [`anthropic`](https://github.com/anthropics/anthropic-sdk-rust) 0.4.0, the official Rust SDK. Public beta, first release 2026-12-16; 20,787 recent downloads on 2026-12-21, some from an older package with the same name | No Sentry integration. The opt-in `opentelemetry-0_33` feature emits one `gen_ai` span per API call | Whether the SDK's own spans are enough for Sentry, like `chat/go-anthropic`. It has no tool runner, so the app would create the agent and tool spans. |
| 11 | `channel-bot/js-chat-sdk` | `chat` (Vercel Chat SDK) 31.5M/month | No AI part | A second bot cell; lower priority because eve covers the row |

**Watch, not yet:**

- `@tanstack/ai` (15.9M/month): Sentry integration is opt-in and two weeks old. Revisit in March 2027.
- `litellm` (112M/30 days): opt-in integration. Worth a cell if a gateway row is added.
- `agno`, `dspy`, `instructor`, `eino` (Go), Genkit Go: no integration; smaller use.
- Symfony AI (`symfony/ai-agent`, 0.47M/month): still 0.x. Wait for 1.0.

**Drop:** `autogen-agentchat` (repo archived, last release 2025-09-30), `llamaindex` on npm (no release since 2025-12-02), `php-mcp/server` (no release since 2025-07-12).

## Other Sentry SDKs: proposed and planned columns

From [`../research/2026-12-05/other-sdks.md`](../research/2026-12-05/other-sdks.md), checked 2026-12-05. No SDK is left out: each one is a column now, a proposed column, a planned column with the example it would start with, or marked "not planned" with the reason.

The rule that gave Go and Rust columns applies here too: a column exists when an app in that language can get agent spans into Sentry today, through the SDK, OpenTelemetry export, or documented manual spans.

### Proposed columns (W5)

| Column | Sentry today | Cells | What they show |
| --- | --- | --- | --- |
| `dotnet` | Automatic: `Sentry.Extensions.AI` wraps any Microsoft.Extensions.AI chat client (sentry-dotnet 7.1.0, 2026-11-26; experimental since 6.0.0, 2025-12-11) | `chat/dotnet-extensions-ai`: ASP.NET Core + Microsoft.Extensions.AI · `multi-agent/dotnet-agent-framework`: Microsoft Agent Framework (`Microsoft.Agents.AI`, 14.8M NuGet downloads) | The most complete SDK outside JS and Python. The multi-agent cell also checks that Agent Framework's own OpenTelemetry spans and Sentry's wrapper don't produce two agent spans for one run. |
| `ruby` | Manual spans only, documented ([Ruby AI agents page](https://docs.sentry.io/platforms/ruby/tracing/instrumentation/custom-instrumentation/ai-agents-module/), updated 2026-11-20). Automatic RubyLLM support is in six draft PRs for a new `sentry-agents` gem ([sentry-ruby#3096](https://github.com/getsentry/sentry-ruby/issues/3096)) | `chat/ruby-llm`: Rails + RubyLLM (17.2M downloads) · `background/ruby-llm-job`: the same agent in an ActiveJob | Today's manual baseline, like plain PHP. When `sentry-agents` ships, the ledger shows the drop in manual lines. |

### Planned columns

Each has the first example we would build. The ledger of that example becomes the SDK team's acceptance target.

| Column | Sentry today | Route into Sentry | First example | Open request |
| --- | --- | --- | --- | --- |
| `java` | No AI code (sentry-java 8.67.0) | OTLP: Spring AI, Koog and ADK Java emit OpenTelemetry `gen_ai` spans; sentry-java has an OTLP module | `chat`: Spring Boot + Spring AI. Expected gaps: no agent span, an extra `spring_ai` system value, prompts in logs not spans | [sentry-java#5233](https://github.com/getsentry/sentry-java/issues/5233) (Spring AI MCP) |
| `react-native` | Manual wrappers for OpenAI, Anthropic, Google Gen AI, LangChain, LangGraph since 8.9.0 (2026-04-23); not on the set-up page | SDK wrappers | `chat`: an Expo chat screen whose trace continues into the JS `chat` backend | none |
| `android` | None | Manual spans | `chat` with Firebase AI Logic | none |
| `kotlin-multiplatform` | None | None today | `chat`: a Koog agent shared by Android and iOS | none |
| `cocoa` | None ([sentry-cocoa#8252](https://github.com/getsentry/sentry-cocoa/issues/8252) says so) | Manual spans | `classifier` or `chat` with Apple Foundation Models on the device | none |
| `flutter` | None | Manual spans | `chat` with `firebase_ai` | [sentry-dart#3566](https://github.com/getsentry/sentry-dart/issues/3566), open since 2026-03-17 |
| `elixir` | None built in. Tracing runs on OpenTelemetry, but the SDK sets each span's op to its name (`chat gpt-4o`, not `gen_ai.chat`), so the Agents views may miss them (untested) | OpenTelemetry | `chat`: Phoenix LiveView + ReqLLM. Its first check: does the run show in the Agents views? | none |
| `symfony` | None, and no docs page | Manual spans through sentry-php | `chat` with `symfony/ai`, whose `Traceable*` decorators a Sentry bundle could hook, as sentry-laravel does for `laravel/ai` | [sentry-symfony#975](https://github.com/getsentry/sentry-symfony/issues/975), closed for lack of detail |

### Not planned

- **Unity, Unreal, Native.** No AI support, no request found, and no common library to build on. The one obvious example is game NPC chat. Revisit if a request appears.
- **Browser.** AI integrations were removed from `@sentry/browser` in 11.0.0 ([sentry-javascript#22438](https://github.com/getsentry/sentry-javascript/pull/22438)). A browser chat UI is covered by `chat/js-ai-sdk`, whose trace starts in the browser and continues on the server.

### Inside the JS column

Bun, Deno and Cloudflare run the same automatic AI integrations as Node since 11.0.0. They are runtimes of the `js` column, not new columns. A Cloudflare Agents SDK cell (`chat` or `channel-bot` on Durable Objects, automatic since 10.69.0) can join the JS column later.
