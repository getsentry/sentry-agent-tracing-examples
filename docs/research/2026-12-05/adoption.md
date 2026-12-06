# Adoption numbers for the agent-tracing examples (fetched 2026-12-05)

## The answer first

- **The current picks hold up.** Every chosen JS, Python, Laravel and Rust library is the top one in its category, or the top one Sentry instruments. Two caveats: the PHP `mcp` slot is empty, and Go's `mcp-go` is as big as the official SDK we picked.
- **Next to add, by real adoption and Sentry gap:**
  1. **Claude Agent SDK, JS and Python.** About 86M npm and 42M PyPI downloads a month. Neither Sentry SDK instruments it.
  2. **OpenAI Agents SDK, JS.** 10.1M npm a month. There is no Sentry JS integration ([getsentry/sentry-javascript#16963](https://github.com/getsentry/sentry-javascript/issues/16963) has been open since 2025-07-11). The Python version already has a cell.
  3. **LangGraph, JS and Python.** 21.8M npm and 62.3M PyPI a month. Both Sentry SDKs already instrument it, but there is no `multi-agent` cell for it.
  4. **Strands Agents and Google ADK, Python.** 38.7M and 11.6M a month. Neither has a Sentry integration, and both emit OpenTelemetry (OTel) spans.
  5. **Laravel MCP.** Only for the empty Laravel `mcp` cell. Most of its 13.8M a month comes in through `laravel/boost` (see the PHP section).
- **Downloads overstate some packages, because other packages pull them in:** `@modelcontextprotocol/sdk`, `mcp`, `@anthropic-ai/sdk`, `pydantic-ai-slim`, `laravel/mcp` and probably `strands-agents`. Each is flagged below.

**How the numbers were collected.** "NOT FOUND" means I tried and could not get the number; I did not estimate one.

| Ecosystem | Where the numbers come from | Window |
|---|---|---|
| npm | `api.npmjs.org/downloads/point/last-month` | 2026-11-04 to 2026-12-03 |
| PyPI | `pypistats.org/api/packages/<pkg>/recent`, field `last_month` | 30 days to about 2026-12-04 |
| Packagist | package `.json`, fields `downloads.monthly` and `downloads.total` | 30 days to 2026-12-05 |
| crates.io | API fields `recent_downloads` and `downloads` | 90 days to 2026-12-05, and all time |

Other sources, all read on 2026-12-05:
- Latest versions and dates come from each registry.
- GitHub stars come from `gh api repos/...`.
- GitHub "dependents" counts come from each repo's `/network/dependents` page. That page counts only the repo's default package. For monorepos, the package it counts is named.
- Go importer counts are the "Known importing modules" figures on pkg.go.dev.
- Which libraries Sentry instruments comes from this repo's own research notes: `docs/research/2026-12-04/js-sdk.md`, `py-sdk.md` and `other-langs.md`.

---

## JavaScript / TypeScript (npm)

| Package | What it is | Downloads, last month | Latest version (date) | Stars (repo) | Sentry JS integration |
|---|---|---:|---|---:|---|
| `@modelcontextprotocol/sdk` | MCP SDK | **392,661,437** | 1.32.2 (2026-10-23) | NOT FOUND | MCP server: yes, automatic. MCP client: no |
| `@anthropic-ai/sdk` | Provider SDK | 313,817,625 | 1.17.0 (2026-12-03) | — | yes |
| `openai` | Provider SDK | 263,212,923 | 7.71.0 (2026-12-05) | — | yes |
| `@sentry/node` (for scale) | — | 250,151,619 | 11.23.0 (2026-12-02) | — | — |
| `ai` (Vercel AI SDK) | Framework | 200,477,294 | 7.1.1 (2026-12-04) | 28,378 (vercel/ai) | yes |
| `@google/genai` | Provider SDK | 143,897,238 | 3.7.0 (2026-12-03) | — | yes |
| `@ai-sdk/openai` | AI SDK provider | 105,635,504 | 4.0.130 (2026-12-04) | — | through `ai` |
| `@ai-sdk/anthropic` | AI SDK provider | 100,269,458 | 4.0.115 (2026-12-04) | — | through `ai` |
| `@anthropic-ai/claude-agent-sdk` | Agent SDK | **85,825,185** | 0.3.337 (2026-12-04) | 1,923 | **no.** [#19273](https://github.com/getsentry/sentry-javascript/issues/19273) is open; [PR #17844](https://github.com/getsentry/sentry-javascript/pull/17844) was closed unmerged |
| `@langchain/core` | Framework | 37,165,508 | 1.5.2 (2026-12-03) | 18,381 (langchainjs) | yes |
| `chat` (Vercel Chat SDK) | Chat bots on Slack, Teams and others | 31,453,697 | 4.45.0 (2026-11-13) | 2,512 (vercel/chat) | no |
| `@mistralai/mistralai` | Provider SDK | 29,224,390 | 4.1.0 (2026-12-02) | — | yes, since 11.0.0 |
| `@langchain/langgraph` | Agent framework | 21,763,532 | 1.7.7 (2026-12-03) | 3,445 (langgraphjs) | yes |
| `@openrouter/ai-sdk-provider` | AI SDK provider | 21,284,671 | 3.1.0 (2026-09-19) | — | through `ai` |
| `@slack/bolt` | Slack apps | 20,730,850 | 5.2.0 (2026-12-04) | — | no AI part |
| `langchain` | Framework | 17,493,764 | 1.6.10 (2026-12-03) | — | yes |
| `@tanstack/ai` | Framework | 15,907,255 | 1.11.0 (2026-12-01) | 3,410 | opt-in, since 11.21.0 |
| `@mastra/core` | Agent framework | 15,385,477 | 1.87.0 (2026-12-02) | 30,015 | yes |
| `@typesafe-ai/sdk` | Classifier SDK | 10,915,169 | 0.7.0 (2026-10-14) | — | yes |
| `@openai/agents` | Agent SDK | **10,129,657** | 0.23.1 (2026-12-01) | 4,065 (openai-agents-js) | **no.** [#16963](https://github.com/getsentry/sentry-javascript/issues/16963) |
| `eve` (Vercel's eve; there is no `@vercel/eve`) | Agent framework | 9,407,389 | 1.9.0 (2026-12-04) | 6,212 (vercel/eve) | opt-in |
| `groq-sdk` | Provider SDK | 5,222,039 | 1.6.0 (2026-08-26) | — | yes |
| `@pinecone-database/pinecone` | Vector store | 4,811,579 | 9.2.0 (2026-11-05) | — | no |
| `pgvector` | Vector store | 4,594,346 | 0.3.1 (2026-11-04) | — | no |
| `@qdrant/js-client-rest` | Vector store | 4,091,077 | 1.20.0 (2026-10-22) | — | no |
| `@flue/runtime` | Agent framework | 2,368,176 | 2.3.1 (2026-11-18) | 8,725 (withastro/flue) | opt-in |
| `chromadb` | Vector store | 1,263,839 | 3.5.0 (2026-06-30) | — | no |
| `llamaindex` | RAG framework | 791,034 | 0.12.1 (**2025-12-02**, no release for a year) | — | no |
| `together-ai` | Provider SDK | 482,550 | 1.3.0 (2026-12-01) | — | yes |

**Package names checked:**
- `eve` is Vercel's: its repository is `github.com/vercel/eve`. The name was also used by an unrelated library from 2011. Old versions below 0.5 had 5,035 of the 1,937,989 downloads in the last week, so nearly all of the traffic is Vercel's eve.
- `chat` is Vercel's Chat SDK: its repository is `github.com/vercel/chat`.
- `@vercel/eve` does not exist on npm.

**GitHub dependents, read 2026-12-05.** Each figure counts the repo's default package only.

| Package counted | Dependent repositories | Dependent packages |
|---|---:|---:|
| `ai` | 112,079 | 10,564 |
| `eve` | 31,677 | 301 |
| `@anthropic-ai/claude-agent-sdk` | 7,514 | 3,356 |
| `mastra` (the CLI, not `@mastra/core`) | 2,169 | 80 |
| `@openai/agents` | 1,663 | 452 |
| `@tanstack/ai` | 515 | 227 |
| `@flue/cli` (not `@flue/runtime`) | 267 | 14 |
| `@modelcontextprotocol/sdk` | NOT FOUND (the page shows 0) | NOT FOUND |

**Where downloads mislead:**
- `@modelcontextprotocol/sdk` (393M) and `@anthropic-ai/sdk` (314M) are pulled in by coding-agent CLIs and by other SDKs. `@anthropic-ai/claude-agent-sdk`, for example, wraps the Anthropic SDK. Treat these two as an upper bound on direct use.
- Mastra's own launch post reports production users: Replit, PayPal, Sanity and Marsh McLennan, the last serving "100,000+ people daily" ([mastra.ai/blog/announcing-mastra-1](https://mastra.ai/blog/announcing-mastra-1), January 2026). These claims come from Mastra itself.

---

## Python (PyPI)

| Package | What it is | Downloads, last 30 days | Latest version (date) | Stars (repo) | Sentry Python integration (3.0.2) |
|---|---|---:|---|---:|---|
| `openai` | Provider SDK | **398,893,384** | 3.65.0 (2026-12-05) | — | yes, automatic |
| `mcp` | MCP SDK | 357,017,597 | 2.3.0 (2026-10-02) | NOT FOUND | server side only |
| `anthropic` | Provider SDK | 217,066,531 | 2.17.0 (2026-12-03) | — | yes, automatic |
| `google-genai` | Provider SDK | 169,468,529 | 3.7.0 (2026-12-02) | — | yes, automatic |
| `langchain-core` | Framework | 160,035,862 | 1.9.1 (2026-12-04) | 150,404 (langchain) | yes, automatic |
| `langchain` | Framework | 157,125,097 | 1.5.2 (2026-11-18) | — | yes, automatic |
| `sentry-sdk` (for scale) | — | 154,570,451 | 3.0.2 (2026-11-30) | — | — |
| `litellm` | Provider gateway | 112,379,336 | 1.112.2 (2026-12-04) | 64,520 | opt-in |
| `fastmcp` | MCP framework | 97,639,122 | 4.2.7 (2026-12-04) | 28,864 | through `mcp`, server only |
| `langgraph` | Agent framework | **62,310,544** | 1.2.25 (2026-12-01) | 45,853 | yes, automatic |
| `pgvector` | Vector store | 44,513,877 | 0.5.1 (2026-10-09) | — | no |
| `claude-agent-sdk` | Agent SDK | **41,773,618** | 0.2.190 (2026-12-04) | 8,714 | **no** |
| `pydantic-ai-slim` | Agent framework, core package | 38,817,472 | 2.79.0 (2026-12-04) | 21,545 (pydantic-ai) | yes, automatic |
| `strands-agents` | Agent framework (AWS) | **38,749,604** | 1.69.0 (2026-12-03) | 9,399 (repo now named `strands-agents/harness-sdk`) | **no** |
| `openai-agents` | Agent SDK | 20,378,855 | 0.26.2 (2026-12-01) | 31,053 | yes, automatic |
| `slack-bolt` | Slack apps | 19,602,294 | 1.31.0 (2026-12-04) | — | no AI part |
| `qdrant-client` | Vector store | 17,073,624 | 1.20.0 (2026-10-22) | — | no |
| `mistralai` | Provider SDK | 14,247,800 | 3.11.0 (2026-12-01) | — | opt-in |
| `google-adk` | Agent framework | **11,596,908** | 2.16.0 (2026-12-03) | 22,550 (adk-python) | **no** |
| `instructor` | Structured output | 10,446,910 | 1.18.0 (2026-11-26) | 14,167 | no |
| `typesafe-sdk` | Classifier SDK | 9,808,241 | 0.7.6 (2026-11-25) | — | opt-in |
| `chromadb` | Vector store | 7,639,081 | 1.5.9 (2026-05-05) | — | no |
| `dspy` | Framework | 7,194,071 | 3.5.0 (2026-11-10) | 39,377 | no |
| `pydantic-ai` | Agent framework, full install | 6,777,659 | 2.79.0 (2026-12-04) | 21,545 | yes, automatic |
| `llama-index-core` | RAG framework | 5,559,074 | 0.14.26 (2026-11-13) | 53,138 (llama_index) | no |
| `agno` | Agent framework | 2,738,905 | 3.3.0 (2026-12-02) | 43,396 | no |
| `crewai` | Agent framework | 2,496,637 | 1.15.50 (2026-12-04) | 61,525 | no |
| `llama-index` | RAG framework | 1,730,419 | 0.14.26 (2026-11-13) | — | no |
| `smolagents` | Agent framework | 754,337 | 1.26.0 (2026-05-29) | 30,670 | no |
| `haystack-ai` | RAG framework | 743,765 | 3.5.0 (2026-11-10) | 27,166 | no |
| `autogen-agentchat` | Agent framework | 434,224 | 0.7.5 (**2025-09-30**) | 61,965 (**repo archived**) | no |
| `semantic-kernel` | Agent framework | 367,234 | 1.47.0 (2026-11-05) | 28,835 | no |
| `ag2` | Agent framework (AutoGen fork) | 246,522 | 1.4.0 (2026-11-29) | 5,105 | no |

**GitHub dependents, read 2026-12-05:**

| Package counted | Dependent repositories | Dependent packages |
|---|---:|---:|
| `langgraph` | 47,743 | 4,097 |
| `litellm` | 27,330 | 4,520 |
| `llama-index` | 25,088 | 730 |
| `crewai` | 19,710 | 1,839 |
| `fastmcp` | 14,932 | 8,822 |
| `instructor` | 10,329 | 628 |
| `pydantic-ai` | 4,939 | 1,008 |
| `agno` | 3,147 | 319 |
| `claude-agent-sdk` | 2,885 | 1,088 |
| `dspy` | 2,312 | 369 |
| `strands-agents` | 2,075 | 431 |
| `openai-agents`, `google-adk`, `smolagents`, `mcp` | NOT FOUND (the page shows 0) | NOT FOUND |

**Where downloads mislead:**
- **`mcp` (357M) is mostly pulled in by other packages.** `claude-agent-sdk`, `strands-agents` and `crewai` all list `mcp` as a required dependency (PyPI `requires_dist`, read 2026-12-05).
- **`pydantic-ai-slim` (38.8M) vs `pydantic-ai` (6.8M).** The full `pydantic-ai` package installs the slim one, and other libraries depend on the slim one directly. Treat about 7M as people installing Pydantic AI themselves, with the slim number as the upper bound.
- **`strands-agents` (38.7M) is probably inflated.** It requires boto3 and the OTel SDK and sits under AWS tooling. AWS's own figure was 14M downloads in total since May 2025 ([The New Stack, Strands Labs launch](https://thenewstack.io/aws-strands-labs-launch/), 2026). Production use is real: AWS says Kiro, Amazon Q and AWS Glue run on it ([AWS blog, Strands 1.0](https://aws.amazon.com/blogs/opensource/introducing-strands-agents-1-0-production-ready-multi-agent-orchestration-made-simple/)).
- **CrewAI has few downloads (2.5M) but the most stars (61.5k) and 19.7k dependent repos.** Its figures of 10M+ agent runs a month and 150 enterprise beta customers date from 2024–2025 ([VentureBeat](https://venturebeat.com/ai/crewai-launches-its-first-multi-agent-builder-speeding-the-way-to-agentic-ai)). I found no independent 2026 figure.
- **`typesafe-sdk` has 9.8M PyPI downloads, close to its 10.9M on npm.** That is high for a young API SDK. Treat both as unexplained until checked.

---

## Laravel and PHP (Packagist)

| Package | What it is | Monthly installs | Total installs | Dependents | Stars | Latest version (date) |
|---|---|---:|---:|---:|---:|---|
| `sentry/sentry` (for scale) | — | 15,591,258 | 303,057,167 | 332 | 1,916 | 4.39.0 (2026-12-01) |
| `laravel/mcp` | MCP server for Laravel | **13,811,802** | 66,058,264 | 372 | 888 | v1.3.0 (2026-11-23) |
| `sentry/sentry-laravel` (for scale) | — | 10,944,380 | 165,824,756 | 183 | 1,346 | 4.31.0 (2026-11-19) |
| `laravel/ai` | Laravel's AI SDK | **4,204,898** | 17,419,313 | 361 | 1,297 | v1.5.0 (2026-12-02) |
| `openai-php/client` | Provider SDK | 3,374,063 | 41,720,439 | 259 | 5,836 | v0.22.0 (2026-10-31) |
| `mcp/sdk` (the official PHP MCP SDK) | MCP SDK | 2,580,092 | 8,809,393 | 170 | 1,686 | v0.10.0 (2026-11-10) |
| `openai-php/laravel` | Provider SDK | 1,221,989 | 14,575,039 | 75 | 3,765 | v0.22.0 (2026-10-31) |
| `prism-php/prism` | LLM framework | 956,175 | 9,149,442 | 74 | 2,430 | v0.103.0 (2026-11-07) |
| `symfony/ai-platform` | Provider layer | 672,396 | 3,354,538 | 148 | 1,254 (symfony/ai monorepo) | v0.15.0 (2026-10-22) |
| `symfony/ai-agent` | Agent framework | 469,972 | 2,133,362 | 70 | same monorepo | v0.15.0 (2026-10-22) |
| `symfony/ai-bundle` | Symfony bundle | 403,034 | 1,947,901 | 23 | same monorepo | v0.15.0 (2026-10-22) |
| `neuron-core/neuron-ai` | Agent framework | 299,859 | 1,840,189 | 50 | 2,186 | 4.1.31 (2026-12-01) |
| `php-mcp/server` | MCP server | 96,418 | 1,018,606 | 32 | 880 | 3.3.0 (**2025-07-12**, no release since) |
| `theodo-group/llphant` | Agent and RAG framework | 48,442 | 640,799 | 11 | 1,719 | 1.10.12 (2026-11-18) |

**Where downloads mislead:**
- **`laravel/mcp` is mostly a dependency of `laravel/boost`.** Boost is a development-time MCP server for coding agents, with 11,371,789 installs a month, and it requires `laravel/mcp`. About 2.4M a month is left for other uses, which still makes Laravel MCP the largest PHP MCP option.
- **`laravel/ai` does not require `prism-php/prism`** (its v1.5.0 `require` list, read 2026-12-05). Prism's installs are separate from Laravel AI's.
- **`php-mcp/server` has had no release since 2025-07-12.** The official `mcp/sdk` has 27× its monthly installs, so `mcp/sdk` is the plain-PHP MCP choice.

Sentry coverage: only `laravel/ai` is instrumented, by sentry-laravel since 4.27.0 (2026-07-15). Plain PHP has no AI integration (from `other-langs.md`).

---

## Go (no download counts)

Importer counts come from pkg.go.dev, read 2026-12-05. Each count is for one package path and one major version, so the counts for different major versions are listed separately.

| Module | What it is | Stars | Importing modules (pkg.go.dev) | Latest release (date) | Native OTel `gen_ai` spans |
|---|---|---:|---|---|---|
| `github.com/getsentry/sentry-go` (for scale) | — | 1,109 | 2,603 | v0.50.0 (2026-10-08) | — |
| `github.com/modelcontextprotocol/go-sdk` | MCP SDK (official) | 5,437 | **3,599** (`/mcp`) | v1.9.0 (2026-11-30) | no |
| `github.com/mark3labs/mcp-go` | MCP SDK | **9,285** | 3,102 (`/mcp`), 2,862 (`/server`) | v1.7.0 (2026-11-30) | no. Its `otel` adapter emits `mcp.*` spans, not `gen_ai` ones |
| `github.com/openai/openai-go` | Provider SDK | 3,561 | 635 (v1), 97 (v2), 591 (v3), v4 NOT FOUND (just released) | v4.3.0 (2026-12-05) | no |
| `github.com/anthropics/anthropic-sdk-go` | Provider SDK | 1,259 | 1,034 (v1), 12 (v2) | v2.18.0 (2026-12-03) | yes, through its tool runner (per `other-langs.md`) |
| `github.com/tmc/langchaingo` | Framework | 9,808 | 478 (`/llms`) | v0.1.15 (2026-10-05) | no |
| `github.com/cloudwego/eino` | Agent framework | **13,774** | 413 (`/schema`) | v0.9.23 (2026-11-09) | no. It has callbacks with vendor sinks |
| `github.com/firebase/genkit/go` | Framework | 6,698 (genkit-ai/genkit, whole repo) | 106 (`/genkit`) | genkit-cli@1.46.0 (2026-11-30), repo-wide tag | opt-in `otelgenai` plugin |
| `google.golang.org/adk` (google/adk-go) | Agent framework | 9,045 | 103 (v1 `/agent`), 60 (v2 `/agent`) | v2.9.0 (2026-12-01) | **yes** |

Notes:
- The modules are now at `google.golang.org/adk/v2`, `github.com/anthropics/anthropic-sdk-go/v2` and `github.com/openai/openai-go/v4` (from each repo's `go.mod`). Examples should import those paths.
- The MCP SDK we picked, `go-sdk`, has slightly more importing modules than `mcp-go` (3,599 vs 3,102), but `mcp-go` has more stars (9,285 vs 5,437).

---

## Rust (crates.io)

| Crate | What it is | Downloads, last 90 days | Total downloads | Reverse deps | Latest version (date) | Stars |
|---|---|---:|---:|---:|---|---:|
| `opentelemetry-otlp` (for scale) | OTLP exporter | 64,591,989 | 212,836,585 | 1,162 | 0.33.1 (last updated 2026-10-09) | — |
| `rmcp` | MCP SDK (official) | **35,014,462** | 59,623,872 | **2,732** | 3.12.1 (2026-12-02) | 4,195 |
| `sentry` (for scale) | — | 21,960,899 | 72,467,907 | 150 | 0.49.6 (last updated 2026-11-16) | — |
| `async-openai` | Provider SDK | 3,989,180 | 11,904,633 | 285 | 0.43.0 (2026-11-01) | 2,042 |
| `rig-core` | Agent framework | **2,484,137** | 5,071,847 | 255 | 0.47.2 (2026-12-02) | 9,388 |
| `genai` | Multi-provider client | 361,097 | 715,927 | 88 | 0.7.7 (last updated 2026-12-03) | 960 |
| `ollama-rs` | Provider SDK | 129,291 | 617,201 | 71 | 0.3.7 (last updated 2026-11-28) | — |
| `mistralrs` | Local inference | 77,979 | 264,103 | 22 | 0.8.1 (last updated 2026-04-02) | — |
| `langchain-rust` | Framework | 14,508 | 168,384 | 6 | 8.0.0 (last updated 2026-11-03) | — |
| `swiftide` | RAG framework | 2,929 | 86,903 | 4 | 0.34.1 (last updated 2026-12-01) | — |
| `anthropic-sdk` | Unofficial Anthropic SDK | 2,023 | 79,838 | NOT FOUND | 0.1.5 (2024-07-23, abandoned) | — |
| `anthropic` (unofficial, AbdelStark) | Unofficial Anthropic SDK | 5,733 | 35,819 | NOT FOUND | 0.0.9 (2026-12-03) | — |

Notes:
- **There is no official Anthropic Rust SDK on crates.io.** A crates.io search for "anthropic", sorted by recent downloads, returns no Anthropic-owned crate (checked 2026-12-05).
- For crates other than `rmcp`, `rig-core` and `async-openai`, the date shown is the crate's last-updated time, not checked against the release date.

---

## What to add next, per language

Each ranking weighs four things, in order:
- how much real adoption the library has, after removing packages that come in only as dependencies
- whether Sentry instruments it today, because a missing integration is a gap worth a cell
- whether a row in our grid is empty for that language
- how hard the cell is to build

### JavaScript
1. **Claude Agent SDK (`@anthropic-ai/claude-agent-sdk`). Rows: `background` or `multi-agent`.**
   - 85.8M downloads a month, 7,514 dependent repos.
   - The largest agent SDK on npm, and Sentry JS does not instrument it. [#19273](https://github.com/getsentry/sentry-javascript/issues/19273) is open, and [PR #17844](https://github.com/getsentry/sentry-javascript/pull/17844) was closed without merging. This is the clearest SDK gap.
2. **OpenAI Agents SDK (`@openai/agents`). Row: `multi-agent`.**
   - 10.1M downloads a month.
   - No Sentry JS integration ([#16963](https://github.com/getsentry/sentry-javascript/issues/16963), open since 2025-07). The Python version already has a cell, so a JS cell shows the same framework with and without an integration.
3. **LangGraph JS (`@langchain/langgraph`). Rows: `multi-agent` or `rag`.**
   - 21.8M downloads a month, plus 37.2M for `@langchain/core`.
   - Already instrumented, so the cell is cheap. It checks the LangGraph `thread_id` conversation key that Sentry JS reads.
4. **Vercel Chat SDK (`chat`) as a second `channel-bot` cell.**
   - 31.5M downloads a month, with no Sentry AI part.
   - Lower priority because eve already covers the row.
5. **Skip for now:**
   - `@tanstack/ai` (15.9M a month; its integration is opt-in and only two weeks old). Revisit in Q1.
   - `llamaindex` (0.79M a month, no release since 2025-12-02).
   - Vector stores. `pgvector` (4.6M) is level with Pinecone (4.8M) and Qdrant (4.1M), so the current pick is fine. No vector store gets Sentry spans either way, because there is no retrieval span convention yet.

### Python
1. **Claude Agent SDK (`claude-agent-sdk`). Rows: `background` or `multi-agent`.**
   - 41.8M downloads a month. Not in sentry-python 3.0.2.
2. **LangGraph. Row: `multi-agent`, or `channel-bot` with `slack-bolt`.**
   - 62.3M downloads a month, 47.7k dependent repos.
   - Already instrumented automatically. It is the most-used agent framework in Python, and today it appears only through the LangChain `rag` cell.
   - It could fill the empty Python `channel-bot` cell, because `slack-bolt` (19.6M a month) has no AI part and LangGraph brings thread-scoped conversations.
3. **Strands Agents (`strands-agents`). Row: `background`.**
   - 38.7M downloads a month, likely inflated (see above). AWS runs it in production for Kiro, Amazon Q and AWS Glue.
   - Requires the OTel SDK. With no Sentry integration, it fits a "native OTel to Sentry" cell like `go-adk`.
4. **Google ADK (`google-adk`). Row: `multi-agent`.**
   - 11.6M downloads a month, 22.6k stars. No Sentry integration; requires the OTel SDK.
   - Pairs with the existing `go-adk` cell: the same framework in two languages.
5. **CrewAI. Row: `multi-agent`.**
   - Only 2.5M downloads a month, but 61.5k stars and 19.7k dependent repos. No Sentry integration.
   - Build it after the four above. Downloads put it well behind them, though stars and dependents put it near the top.
6. **Watch list:**
   - `litellm`: 112M a month, with an opt-in integration. Worth a cell if a "gateway" row is added.
   - `agno` (2.7M), `dspy` (7.2M) and `instructor` (10.4M): none are instrumented.
7. **Drop:** `autogen-agentchat`. Its repo was archived (pushed 2026-11-12) and its last release was 2025-09-30.

### Laravel
1. **`laravel/mcp`. Row: `mcp`, now empty.**
   - About 2.4M installs a month outside `laravel/boost`.
   - `laravel/ai` already has `McpTool`/`McpServerTool`, so one app can show both ends of an MCP call.
2. Nothing else ranks. `laravel/ai` (4.2M a month) already fills three rows, and `openai-php/laravel` (1.2M) adds nothing new to trace.

### Plain PHP
1. **The official `mcp/sdk`. Row: `mcp`.**
   - 2.58M installs a month, against 96k for `php-mcp/server`, which has had no release since 2025-07.
   - All spans would be written by hand, because sentry-php has no AI integration.
2. **`prism-php/prism`. Row: `chat` or `background`.**
   - 0.96M installs a month, 2.4k stars. No OTel and no Sentry support.
   - Only worth a cell if a second hand-instrumented PHP example is wanted.
3. Symfony AI (`symfony/ai-platform`, 0.67M a month) is still pre-1.0, at v0.15.0. Wait for 1.0.

### Go
1. **`mark3labs/mcp-go`.** It has about as many importers as the official SDK (3,102 vs 3,599 modules) and more stars (9,285 vs 5,437). Add it only if a second MCP cell is wanted, since `go-sdk` is the official choice.
2. **`openai-go`. Row: `chat` or `background`, as the raw-client gap.**
   - About 1,300 importing modules across v1 to v3. No OTel output at all.
   - This is the Go counterpart to `mistral-support`: every span is written by hand.
3. **`cloudwego/eino`.** The most-starred Go agent framework (13.8k), with 413 importing modules. Its callbacks would need a small `gen_ai` adapter, so it fits only after the OTLP route is documented.
4. **Genkit Go.** It has an opt-in `otelgenai` plugin, but it is small in Go (106 importing modules). Low priority.

### Rust
1. **`async-openai`. Row: `chat`, as the raw-client gap.**
   - 3.99M downloads in 90 days, 285 reverse deps. More downloads than `rig-core` (2.48M).
   - All spans would be written by hand.
2. The current `rig-core` and `rmcp` picks are the leaders. `rmcp` has 35M downloads in 90 days and 2,732 reverse deps. Nothing else in Rust AI comes close (`genai`: 361k in 90 days).
3. There is no official Anthropic Rust crate to add.

---

## Not found
- Stars for `@modelcontextprotocol/sdk` and `mcp`: not fetched.
- GitHub dependents for `openai-agents` (Python), `google-adk`, `smolagents` and both MCP SDK repos: the page showed 0, which GitHub uses when it has no count.
- pkg.go.dev importers for `openai-go/v4`: the page had no count, because v4 was released 2026-12-05.
- Reverse deps for the unofficial Rust Anthropic crates: not fetched.
- Any independent 2026 figure for CrewAI's customers or agent runs.
