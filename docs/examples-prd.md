# Agent tracing examples: PRD

**Status:** approved 2026-12-05 · **Date:** 2026-12-04, updated 2026-12-05 · **Scope:** the examples system and the example matrix. The software factory example is separate work that builds to this system.

## Summary

- **What we build:** a sparse matrix of example apps, with agent types as rows and languages as columns. There are 7 rows and 23 cells (one cell = one row built in one language). JS and Python cover most rows. Laravel, plain PHP, Go and Rust each take the 2–3 rows most natural for them.
- **The rules every cell follows** are in [`docs/system/`](system/README.md):
  - a baseline Sentry setup per SDK that does not count as manual work ([`baseline.md`](system/baseline.md))
  - a trace contract per row: checks on what the SDK sends ([`contracts.md`](system/contracts.md))
  - one checker that captures and checks every language the same way ([`checker.md`](system/checker.md))
  - a ledger that records every Sentry line beyond the baseline and who could remove it ([`ledger.md`](system/ledger.md))
  - seven real-world privacy patterns, each shown in the cell where it is most common ([`privacy.md`](system/privacy.md))
  - every provider and integration in use, with adoption numbers, the next ones to add, and the SDKs that have no agent tracing yet ([`coverage.md`](system/coverage.md))
- **The checker** runs each cell's real app, real SDK and real framework, two ways:
  - **in CI, against [emulate](https://github.com/vercel-labs/emulate)**, Vercel Labs' local copies of the model APIs, Slack and GitHub, with scripted replies. Free, offline, no keys.
  - **live, against real OpenRouter and a real Sentry project.** Every cell passes one live run before it lands.

  A local stand-in for Sentry ingest captures what the SDK sends, both Sentry envelopes and OpenTelemetry OTLP, and the checker evaluates the contract against it.
- **CI never blocks a showcase.** Only a broken build, an unmarked Sentry line, or a regression blocks a merge. A cell that can't run in CI, such as the Vercel Board one, is `live-only` and still lands.
- **The current demos** are inputs, not things to keep:
  - The audit found **80 Sentry items beyond the baseline** in the six existing apps: 32 app choices, 26 SDK gaps, 12 framework gaps, 10 product questions. Every app sets the agent name by hand or has none. Five of six pick a conversation id by hand, each with a different meaning.
  - Three demos move into the matrix, one is retired, and `mistral-support` stays where it is because a sentry.io cookbook page links to it.
- **Research corrected the brief in several places.** The main ones:
  - `@sentry/node/orchestrion` does not exist. `init` installs the instrumentation hook itself since 11.0.0.
  - The `dataCollection` "flips to all-on" problem ended with 11.0.0.
  - sentry-python 3.0 is out and changed content capture.
  - Laravel's classifier spans use the op name that was deprecated four days after they shipped.
  - Vercel AI Gateway has no mock mode. The tool that does this job is emulate.
  - Before eve 1.14, `Sentry.eveInstrumentation()` recorded Slack DMs, overriding eve's own privacy rule.

  Details are under [What the research found](#what-the-research-found).

## Goal

Show how Sentry traces many different kinds of agents, with as little manual setup as possible. Tracing should come from the SDKs: sentry-javascript and sentry-python, and the SDKs now starting agent tracing (Laravel, plain PHP, Go and Rust). Any manual instrumentation an example needs is written down, justified, and classed as one of:

- an app choice
- a Sentry SDK gap
- an agent-framework gap
- a Sentry product decision

**Success looks like:**

1. Every cell passes its row's contract, or lists each failing check as a known gap with a ledger entry.
2. The root ledger table shows, per cell, how many lines of manual Sentry code remain and whose gap each one is.
3. When an SDK release closes a gap, the weekly run notices, and the manual line is deleted.
4. For Go, Rust and plain PHP, the cells show today's baseline and serve as the acceptance target for those SDK teams.

**Not goals:**

- Durable long-running agents and sandboxed coding agents: the software factory covers these.
- Testing each SDK integration in isolation: [getsentry/testing-ai-sdk-integrations](https://github.com/getsentry/testing-ai-sdk-integrations) does that with generated probe programs for JS and Python (last push 2026-11-24). This repo tests whole apps of a given agent type, in all six languages, and adds the ledger.
- Showing that the Sentry UI renders correctly. The checker sees what the SDK sends, not what the product shows. Each new cell gets one live run against a real Sentry project, recorded in its README.

## The matrix

### Rows: one per agent type

Each row adds something to check that no other row checks.

| Row | What it is | What only this row checks |
| --- | --- | --- |
| `chat` | A chat assistant inside a web app, beside the app's normal request tracing | An HTTP root span; app spans (database, HTTP) nested under the tool that opened them; a conversation that spans turns |
| `multi-agent` | An orchestrator that hands work to subagents | Distinct agent names; subagent spans nested under the orchestrator; handoff order; which conversation subagents belong to; for the Board cell, a worker in another process linked to the lead's trace |
| `background` | A headless agent run by a job: a CI PR reviewer, a scheduled job, a queue worker | A job root span, not HTTP; one conversation per run; every span delivered although the process exits |
| `channel-bot` | A bot in long-lived chat threads, such as Slack | One conversation across many webhooks and processes, over days; the user shown on the conversation |
| `rag` | An agent that retrieves documents before answering | Embedding and retrieval spans, ordered before the answer. Exposes the missing retrieval convention. |
| `mcp` | An agent calling its own MCP server, with both ends traced | Trace continuity across the MCP transport; a client-side tool span; MCP tool errors |
| `classifier` | A fixed-answer decision that gates or routes an agent, plus a judge of the reply | `gen_ai.decide` spans: placement before the agent, answer content, "no" is not an error |
| `coding-factory` | Owned by the factory work | Its own contract, proposed by that work |

**Considered and left out:**

- **Voice / realtime.** No SDK instruments realtime APIs. JS's OpenAI integration covers `responses`, `chat.completions`, `embeddings`, `conversations` and `decisions.create` only (`ai/openai/constants.ts`, develop at `82e7035`, 2026-12-05). Without SDK support the row would be all manual spans, with no SDK behavior to compare. Revisit when an SDK adds realtime.
- **Extraction pipeline with an LLM judge.** The judge half is in `classifier`. Extraction (`gen_ai.extract`) is emitted only by the JS Vercel AI SDK integration (since 11.18.0, 2026-11-25), TypeSafe, and Workers AI. It can join the JS classifier cell as an optional second step later.
- **A separate guardrail or moderation row.** Gates, routers, guardrails and judges all produce the same trace: ask a fixed-answer question, then branch. They differ in what the app does with the answer. See the [classifier research](research/2026-12-04/classifiers.md) (2026-12-04).

### Columns: languages

`js`, `python`, `laravel`, `php` (plain PHP), `go`, `rust`. Proposed for W5: `dotnet`, `ruby`. Planned columns for the other SDKs are in [`coverage.md`](system/coverage.md#other-sentry-sdks-proposed-and-planned-columns).

### Cells

Wave numbers are the build order, explained under [Plan](#plan). "From X" means the cell reworks an existing demo. Each framework is chosen because it is the most-used agent library in that language for that row, and its Sentry coverage is noted.

| Row | js | python | laravel | php | go | rust |
| --- | --- | --- | --- | --- | --- | --- |
| `chat` | **js-ai-sdk**: Next.js + AI SDK 7, from storefront-commerce · W1 | **python-pydantic-ai**: FastAPI + pydantic-ai, auto-instrumented · W2 | **laravel-ai**: `laravel/ai` conversational agent, auto-instrumented since 4.27.0 · W2 | — | **go-anthropic**: `net/http` + `anthropic-sdk-go` tool runner, which emits OTel `gen_ai` spans natively · W4 | — |
| `multi-agent` | **js-mastra**: Mastra, default integration that sets agent names · W2 <br> **js-board**: a lead agent and worker agents in separate processes, coordinating through [Vercel Board](https://vercel.com/blog/introducing-vercel-board) tasks · live-only · W3 | **python-openai-agents**: OpenAI Agents SDK handoffs · W2 | — | — | — | — |
| `background` | **js-flue**: PR reviewer in GitHub Actions, from github-harness-flue · W1 | — | **laravel-ai-queue**: queued `laravel/ai` agent · W3 | **php-openai**: `openai-php/client` CLI tool loop, all spans manual · W3 | **go-adk**: adk-go worker, OTel export through `sentryotlp` · W4 | **rust-rig**: Rig CLI agent, OTLP export · W4 |
| `channel-bot` | **js-eve**: eve Slack bot, from slack-agent-eve · W1 | — (later, when a Python Slack agent stack has a Sentry integration) | — | — | — | — |
| `rag` | **js-ai-sdk-rag**: AI SDK `embed` + Postgres pgvector · W3 | **python-langchain**: LangChain retriever + pgvector · W3 | — | **php-neuron**: Neuron AI RAG, spans from its observability events · W3 | — | — |
| `mcp` | **js-mcp-sdk**: TypeScript MCP SDK server + AI SDK MCP client · W3 | **python-fastmcp**: MCP Python SDK server + OpenAI Agents client · W3 | — | — | **go-mcp-sdk**: official Go MCP SDK server, spans manual · W4 | **rust-rmcp**: rmcp server, spans manual · W4 |
| `classifier` | **js-ai-sdk-decide**: AI SDK `experimental_decide` (or OpenAI `decisions.create`) · W2 | **python-typesafe**: `typesafe-sdk` + opt-in `TypeSafeIntegration` · W2 | **laravel-ai-classify**: `laravel/ai` `Classification` · W2 | — | — | — |

Per column: JS has 8 cells, Python 5, Laravel 3, PHP 2, Go 3, Rust 2.

**Why a Board cell.** Board (experimental since 2026-11-18) is the first common way to run agents as separate processes that hand each other tasks. No other cell shows multi-agent work across processes. Board carries no trace context, so the cell shows that gap and the one-line workaround: put `sentry-trace` and `baggage` in the task data. See [`research/2026-12-05/board.md`](research/2026-12-05/board.md).

**Why each smaller column got its rows** (sources: [other-langs research](research/2026-12-04/other-langs.md), 2026-12-04):

- **Laravel: `chat`, `background` (queued), `classifier`.** `laravel/ai` (v1.5.0, 2026-12-02) has conversational agents, queued agents and `Classification`, and sentry-laravel traces all three. These are the three things a Laravel app does with it.
- **Plain PHP: `background`, `rag`.** sentry-php (4.39.0, 2026-12-01) has no AI instrumentation, and no PHP library emits `gen_ai` spans. `openai-php/client` with hand-written spans is the honest baseline. Neuron AI (4.1.31, 2026-12-01) is the most-used PHP agent framework outside Laravel that has event hooks, and RAG is its strong suit.
- **Go: `chat`, `background`, `mcp`.**
  - adk-go (v2.9.0, 2026-12-01) and anthropic-sdk-go (OTel on by default since about 1.81.0, 2026-10-14) both emit OTel `gen_ai` spans. sentry-go's `sentryotlp` exporter carries them to Sentry unchanged, and Sentry's ingest maps them into the Agents views ([relay#6307](https://github.com/getsentry/relay/pull/6307), 2026-08-14; [relay#6474](https://github.com/getsentry/relay/pull/6474), 2026-10-06).
  - HTTP services, workers and MCP servers are what Go is used for.
- **Rust: `background`, `mcp`.** Rig (v0.47.2, 2026-12-02) emits `gen_ai` spans and is idiomatic as a CLI agent. rmcp (v3.12.1, 2026-12-02) is the official MCP SDK but has no per-request spans.

### Picks, adoption, and what comes next

[`coverage.md`](system/coverage.md) lists every provider and integration the cells use, with download numbers (fetched 2026-12-05) and Sentry's support for each. The short version:

- **Every pick holds up.** Each chosen library is the most-used one in its slot, or the most-used one Sentry instruments ([adoption research](research/2026-12-05/adoption.md)).
- **Next cells, ranked by real use and by the size of the Sentry gap:**
  1. Claude Agent SDK, JS and Python: about 86M npm and 42M PyPI downloads a month, and neither SDK instruments it.
  2. OpenAI Agents SDK, JS: 10.1M a month, no JS integration. The Python version already has a cell.
  3. LangGraph, JS and Python: 21.8M and 62.3M a month, already instrumented, but no `multi-agent` cell yet.
  4. Strands Agents and Google ADK, Python: no integration; both emit OpenTelemetry spans.
  5. Laravel MCP and the official PHP MCP SDK, for the empty `mcp` cells in those columns.
- **Two more columns are proposed for W5** ([other SDKs research](research/2026-12-05/other-sdks.md), 2026-12-05):
  - **`dotnet`**: automatic tracing through `Sentry.Extensions.AI`. Cells: `chat` (ASP.NET Core + Microsoft.Extensions.AI) and `multi-agent` (Microsoft Agent Framework).
  - **`ruby`**: documented manual spans today, automatic RubyLLM support in draft. Cells: `chat` (Rails + RubyLLM) and `background` (the same agent in a job).
- **Every other Sentry SDK is listed, not left out.** Java, React Native, Android, Kotlin Multiplatform, Cocoa, Flutter, Elixir and Symfony are planned columns in `coverage.md`, each with the first example we would build and the gap it would show. Java can already send spans over OTLP, like Go and Rust. Unity, Unreal and Native are "not planned" with the reason. Bun, Deno and Cloudflare belong to the JS column.

## The system

The full rules are in [`docs/system/`](system/README.md). The choices, and why:

### 1. Baseline

`init` with a DSN, turning traces and logs on, and the documented preload or framework hook. Anything else is a manual item. Four choices go beyond the brief:

- **An opt-in integration is a manual item.** Example: Python's `TypeSafeIntegration()`. A line an app must know to write is the kind of friction this repo measures.
- **A documented framework hook is baseline.** Examples: `withSentryConfig`, `eveInstrumentation`, `createFlueInstrumentation`. The root table still flags it.
- **OpenTelemetry export is baseline for Go and Rust** when the agent library emits `gen_ai` spans itself. Their gaps then show up as failing checks, which is what an acceptance target needs.
- **No content-capture setting.** Prompts and replies are recorded by default in `@sentry/node` 11.0.0 (2026-09-23), `sentry-python` 3.0.0 (2026-11-23) and `sentry-laravel` 5.0.0-beta1 (2026-11-18). No SDK reads an environment variable for it. So the `SENTRY_AI_RECORD_INPUTS/OUTPUTS` pair is dropped: it existed only to keep two switches in sync, and the current SDKs have one default.

### 2. Trace contract

[`contracts.md`](system/contracts.md) defines:

- **17 checks every row shares:** operation names, complete model-call spans, token math, one span per model call, agent names, tools under agents, failed tool equals error status, conversation ids, one trace per turn, errors in the turn's trace.
- **1 to 6 checks per row.**

Each check is **required**, **pending** (waits for a product decision and is reported but never fails), or **advice**.

Three contract choices worth reviewing:

- **Token double counting is checked as "no model-call span inside another model-call span".** That is the real double count: two emitters reporting the same call. Usage on an agent span is allowed. The conventions put usage on both levels and tell queries to filter on `ai_client`. The SDKs disagree: JS Vercel AI (since 11.20.0, 2026-11-27), LangGraph and Mastra sum onto the agent span, and Python 3.x does not. So `agent-usage-adds-up` is advice only, and the mismatch is decision P8.
- **The conversation id on errors and logs is pending.** No doc says errors or logs carry `gen_ai.conversation.id`, and neither SDK adds it. JS `conversationIdIntegration` stamps only `gen_ai.*` spans (develop, 2026-12-05); Python stamps only AI spans (3.0.2). Four of six current apps copy it by hand. The proposed key, the same name as a tag on errors and as an attribute on logs, is decision P3.
- **A failed tool must mark its span as an error. An error event is not required.** An agent often recovers from a failed tool. Whether that should also be an issue is decision P14.

### 3. Checker

Described in [`checker.md`](system/checker.md):

- **A local receiver** that stands in for Sentry ingest. Every cell's DSN points at it. It accepts:
  - envelopes: transactions, streamed `span.v2` items, errors, logs
  - OTLP/HTTP traces
- **emulate** in front of the model APIs, Slack and GitHub in CI, and **real OpenRouter** in live runs.
- **A contract and privacy evaluator.**

It never touches app code, so it is the same for all six languages.

Why each part looks like this:

- **Capture outside the process.** An in-process hook like `beforeSendSpan` differs per SDK, and it would test our hook rather than what the SDK actually sends.
- **Own receiver, not Spotlight.** Spotlight 4.12.2 (2026-12-04) has no OTLP route, so the Go and Rust cells would be invisible to it. The envelope parser is copied from testing-ai-sdk-integrations (`679dea2`, MIT), which already reads `span.v2` items. Error, log and OTLP handling are new.
- **Not telemetry-contracts.** [telemetry-contracts](https://github.com/getsentry/telemetry-contracts) compares Sentry's attribute files with OpenTelemetry's and reads no spans. Its README says runtime checks belong elsewhere. Its old rule engine (commit `08e001a`) is a useful design reference for the evaluator.
- **emulate, not our own recorder** ([research](research/2026-12-05/emulate.md)). The first draft planned a proxy that records real replies and plays them back. emulate is better here:
  - it also covers Slack and GitHub, which `channel-bot` and `background/js-flue` need
  - scripted tool calls come in a fixed order, while recordings break when a framework puts a timestamp into a prompt
  - every language reaches it with a base-URL change
  - it returns token usage (estimated at 1 token per 4 characters), so token checks still run

  The SDK, the framework and the app all run for real. Only the remote API is scripted.
- **Not the other "mocks".** Vercel AI Gateway has no mock or response cache ([research](research/2026-12-05/mocking.md), 2026-12-05). eve's `mockModel()` and the AI SDK's `ai/test` replace the model object in code, so Sentry's integrations never fire. OpenRouter's response cache reports 0 tokens on a hit, so live runs never send its header.
- **emulate's gaps:** no embeddings (a ~50-line custom emulator in the checker fills it), no Mistral API shape, no Board. Each is covered in `checker.md`.
- **Two CI levels.** `emulated` cells run their contract on every pull request. `live-only` cells (Board, and anything else emulate has no copy of) build and lint in CI, and their contract is proven by a live run started by hand. What blocks a merge: a broken build, the ledger lint, or a check that passed on `main` and now fails. A new cell's failing checks are posted on the pull request but never block it.
- **The verification loop follows Lauren Tan's pstack approach** ([research](research/2026-12-06/verification-loops.md), 2026-12-06):
  - a `doctor` check before any run
  - `inconclusive` instead of a pass when a capture is empty
  - every required check seen failing once on real data
  - an independent verifier for each cell's landing live run, working only from the cell README
  - a by-hand `maintain` pass that reruns stale cells and sorts each finding into drift, harness gap or broken cell
  - a table of every rule and the check that enforces it
- **No scheduled spend.** Live runs are started by hand on a maintainer's machine, print their cost, and stop at a per-run cost cap. A scheduled run is revisited after W1.

### 4. Manual-instrumentation ledger

Described in [`ledger.md`](system/ledger.md):

- **A marker** in the code: `// sentry-manual: <id>`. It covers its line, or, on a line of its own, the block below it.
- **An entry** in the cell's `sentry-manual.yaml`, with these fields: what, why, class (`app` / `sdk` / `framework` / `product`), owner, tracking link, status, the checks it affects, and the date.
- **A lint** that fails CI on any unmarked Sentry line, using per-language patterns.
- **A report** that generates the root table and the list of product decisions.

Two additions to the brief:

- **A gap may be "visible" instead of worked around.** A visible gap has no code; the check is listed as an expected failure. The rule: work around a gap only if, without the workaround, the view the row exists to show would be empty or wrong. Visible gaps make the cells honest acceptance targets. An expected failure that starts passing fails the weekly run, which is how an SDK release that closes a gap gets noticed with no extra machinery.
- **Upstream items are drafted, not filed.** The `tracking` field can point to a draft in `docs/system/drafts/` until the repo owner approves filing. Filing notifies maintainers.

### 5. Metric

Per cell, from the ledger:

- **gap lines:** non-blank code lines covered by `sdk`, `framework` or `product` entries
- **app lines:** lines covered by `app` entries
- **items** per class
- **contract checks:** passed, and expected to fail

The headline number is gap lines, because app lines are legitimate. A weekly job appends a row to `docs/system/metrics.csv` whenever a cell's locked SDK version changes, so the trend across SDK releases is a line per cell. A weekly upstream-watch job flags ledger entries whose tracking issue or pull request has closed.

### 6. Privacy patterns

Described in [`privacy.md`](system/privacy.md), from the [privacy research](research/2026-12-05/privacy.md) (2026-12-05). Seven patterns that real apps use, each shown in the cell where it is most common:

| Pattern | Main cell |
| --- | --- |
| No prompts or replies outside development | `background/go-adk` |
| Per-customer opt-out, for customers with zero data retention | `chat/js-ai-sdk` |
| Record public Slack channels only, not DMs | `channel-bot/js-eve` |
| Redact personal data (emails, card numbers) in prompts | `classifier/python-typesafe` |
| Keep secrets in MCP tool arguments out | `mcp/js-mcp-sdk` |
| Send nothing for opted-out users; hash user ids | `multi-agent/python-openai-agents` |
| Redact retrieved customer records | `rag/js-ai-sdk-rag` |

Each pattern except the Slack audience one, which exists only in eve, has a second cell in another language, so the gap between SDKs shows. Privacy settings are app choices in the ledger. The checker proves each one with seeded values: a fake email planted in a prompt must not appear anywhere in what the SDK sent, and spans must still arrive with content turned off.

### 7. Repo conventions

Described in [`system/README.md`](system/README.md):

- **Layout:** `examples/<row>/<column>-<framework>/`, with self-contained installs and no workspace root.
- **Per cell:** `example.yaml` (row, agents, entry kind, scenarios, CI level, emulate services, outside APIs, privacy patterns, expected failures), `sentry-manual.yaml` and `emulate.yaml`.
- **Agent names:** fixed and kebab-case.
- **Environment:** `SENTRY_DSN`, `OPENROUTER_API_KEY`, and `MODEL_BASE_URL`, which every cell must read so the checker can point it at emulate.
- **Providers:** OpenRouter by default, with `provider: { data_collection: "deny" }`. A cell calls a provider directly only when the thing it shows needs an API OpenRouter does not serve. The known case is OpenAI-shaped `decisions.create`, reached through Vercel AI Gateway.
- **Adding a cell:** a 10-step checklist that ends with a live run.

## What the research found

All research was done 2026-12-04/05 against the newest sources available. The dated reports are in [`docs/research/2026-12-04/`](research/2026-12-04/) and [`docs/research/2026-12-05/`](research/2026-12-05/). These are the facts the design relies on.

### JS: `@sentry/node` 11.23.0 (2026-12-02), develop `82e7035` (2026-12-05)

- **Integrations on by default, when tracing is on:**
  - langChain, langGraph, mastra, piAi (11.13.0), piDurable (11.6.0), vercelAI, openAI, anthropicAI, googleGenAI, mistralAI, groq, togetherAI, typesafe (11.1.0)
  - aws (Bedrock)
  - mcpServer, which is on even without tracing (11.1.0)
- **Opt-in:** `tanstackAIIntegration` (11.21.0), `createFlueInstrumentation`, `eveInstrumentation`, Cloudflare `instrumentAgentWithSentry`.
- **Corrections to the brief:**
  - The preload is `--import @sentry/node/import`; `@sentry/node/orchestrion` was never an export.
  - Since 11.0.0, `init` installs the module hook. The real rule is that **an AI library must load after `init`**. A library loaded before is silently untraced, with only a debug-level log.
  - With no `tracesSampleRate`, no AI integration installs.
- **`dataCollection`:** passing any key switched unlisted categories on from 10.54.0 (2026-05-26) to 10.78.0 (2026-10-28). Since 11.0.0 everything is on by default anyway. The real friction now is the reverse: apps list every "off" by hand.
- **Flushing:** a short script that exits on its own needs no `flush()` since 11.10.0 (2026-10-28). On 11.0.0–11.9.x it lost spans.
- **Missing:**
  - an agent-name API ([#20041](https://github.com/getsentry/sentry-javascript/issues/20041) was closed as not planned on 2026-10-30)
  - handoff spans
  - MCP client tracing
  - integrations for `@openai/agents` ([#16963](https://github.com/getsentry/sentry-javascript/issues/16963), open since 2025-07-11) and the Claude Agent SDK ([#19273](https://github.com/getsentry/sentry-javascript/issues/19273), open since 2026-02-11)
- **Hand-written tool loops** on raw clients get chat spans only. The exception is Anthropic's tool runner: `execute_tool` since 11.10.0, `invoke_agent` since 11.12.0.
- **`onSpanStart`/`onSpanEnd` hooks** (11.15.0, 2026-11-19) are the only way to set an agent name on raw-client calls.

### Python: `sentry-sdk` 3.0.2 (2026-11-30), master `20004c6` (2026-12-04)

- **Auto-enabled:** openai, anthropic, google_genai, cohere, huggingface_hub, langchain, langgraph, openai_agents, pydantic_ai, mcp (server only), boto3.
- **Opt-in:** litellm, mistral, typesafe.
- **Absent:** Claude Agent SDK, CrewAI, AutoGen, Strands, smolagents, Agno, LlamaIndex, Google ADK, DSPy.
- **Corrections for 3.x:**
  - `send_default_pii` and `include_prompts` are gone. `data_collection={"gen_ai": ...}` is on by default.
  - `ai_track` was removed.
  - Spans always stream.
  - Handoff spans were removed ([getsentry/sentry-python#7564](https://github.com/getsentry/sentry-python/pull/7564)). Handoffs now show as sibling `invoke_agent` spans.
  - `set_conversation_id` reaches AI spans only.
  - `invoke_agent` spans carry no token usage.

### Laravel: `sentry-laravel` 4.31.0 (2026-11-19)

- **Releases:**
  - `laravel/ai` tracing shipped in 4.27.0 (2026-07-15, [#1147](https://github.com/getsentry/sentry-laravel/pull/1147)).
  - `setConversationId` and classification spans shipped in 4.29.0 (2026-10-08; [#1193](https://github.com/getsentry/sentry-laravel/pull/1193), [#1181](https://github.com/getsentry/sentry-laravel/pull/1181)).
- **Open:**
  - [#1287](https://github.com/getsentry/sentry-laravel/pull/1287) (2026-12-04) finishes tool and embeddings spans that fail.
  - [#1153](https://github.com/getsentry/sentry-laravel/issues/1153) (2026-07-31): tokens are sometimes missing.
- **Classification spans use the deprecated op.** They are `gen_ai.evaluate`, which was deprecated in favor of `gen_ai.decide` on 2026-10-12, four days after it shipped. They still are on master (2026-12-05).

### Plain PHP, Go and Rust

- **Plain PHP:** sentry-php 4.29.0 only changed how `gen_ai.*` spans are packaged; there is no AI instrumentation.
- **Go:**
  - sentry-go has no AI support ([#1057](https://github.com/getsentry/sentry-go/issues/1057) was closed as not planned on 2025-07-17).
  - Sentry accepts OTLP directly and maps `gen_ai.operation.name` to ops. So Go can send `gen_ai` spans with no Sentry AI code.
- **Rust:**
  - sentry-rust has no AI support.
  - Its `sentry-opentelemetry` crate does not map `gen_ai` ops, which is why the Rust cells export OTLP.
- **Docs:** the Agents getting-started page (2026-11-23) does not mention OTLP, Go or Rust.

### Conventions: sentry-conventions 0.35.0 (2026-11-20)

- **Ops:** `invoke_agent`, `chat`, `generate_content`, `text_completion`, `embeddings`, `execute_tool`, `decide`, `extract`, `memory.client`.
- **Deprecated:** `handoff`, `rerank`, `responses`, `evaluate`.
- **No retrieval or vector-database convention.** The memory span (`search_memory`) is the closest.
- **Token usage** sits on both agent and model-call spans. Sums should filter on `ai_client`.
- **The `decide` message shape conflicts.** The JSON schemas merged 2026-11-26 ([#833](https://github.com/getsentry/sentry-conventions/pull/833) and [#834](https://github.com/getsentry/sentry-conventions/pull/834)) forbid the `type: "evaluation"` key. Every SDK sends that key, and the Sentry UI requires it to show a decision.

### Classifiers

- **Decision models arrived in autumn 2026:**
  - TypeSafe Jev SDKs (2026-09)
  - OpenAI Decisions API (beta 2026-10-06)
  - Google `gemini-decision-1` (2026-11-11)
  - Cloudflare Clef (2026-10-01)
  - AI SDK `experimental_decide` (7.0.128, 2026-10-05)
- **They produce `gen_ai.decide`,** which the Conversations transcript shows as a decision row with answers, probability bars and confidence.
- **Structured-output classifiers** (`Output.choice`, instructor, `Prism::structured`) show up as plain chat spans.
- **Classifier labels can't be searched.** No vendor-neutral attribute exists for the label or confidence; OTel's `gen_ai.evaluation.result` event is still at Development status (v0.1.0, 2026-11-21).

### Privacy (2026-12-05)

- **Every SDK records prompts and replies by default,** except sentry-laravel 4.x, which records none until `data_collection` is set. OpenTelemetry's own default is none.
- **Only JS can decide per call.** Since 11.15.0 (2026-11-19), `recordInputs` and `recordOutputs` can be functions that run in the request's context, so they can read the tenant or user. Python 3.x removed its per-integration switch; PHP has none.
- **Server-side scrubbing reaches AI content.** Since Relay 26.11.0 (2026-11-15), the default scrubbers replace emails, card numbers, IBANs, US SSNs and bearer tokens inside `gen_ai.*` attributes.
- **eve plus Sentry recorded DMs until eve 1.14.** `Sentry.eveInstrumentation()` asks eve for full content, which overrode eve's metadata-only rule for Slack DMs and private channels. Later versions keep that rule in production.

### Model access and fake replies (2026-12-05)

- **OpenRouter serves** Chat Completions, Responses, Anthropic Messages, embeddings and its own decisions routes, and always returns token usage. It does not serve OpenAI's `/v1/decisions`.
- **OpenRouter's response cache** reports 0 tokens on a hit and keeps entries 24 hours. Not usable for token checks.
- **Vercel AI Gateway** has no mock mode and no response cache. eve's `mockModel()` and AI SDK `ai/test` skip HTTP, so Sentry's integrations never see the call.
- **emulate** `@emulators/ai` 0.15.0 (2026-11-26) serves the main model wire formats and five decision APIs, with strict mode and estimated usage. It has no embeddings. Its Slack and GitHub services cover the bot and PR-reviewer cells.

### Vercel Board (2026-12-05)

- Experimental since 2026-11-18 and free. Channels, threads, tasks that agents claim, schedules and watchers, reached through the CLI, a JS SDK and the Vercel MCP server.
- No trace propagation and no OpenTelemetry story. emulate does not cover it.

## Migrating the current demos

| Demo (last commit) | Becomes | Notes |
| --- | --- | --- |
| `storefront-commerce` (2026-09-23) | `examples/chat/js-ai-sdk` | Replace the fake database and its hand-built `db.query` spans with a real local database the SDK instruments, so app spans need no code. Drop the content switch, which never reached the browser anyway. |
| `slack-agent-eve` (2026-09-24) | `examples/channel-bot/js-eve` | Re-check against 11.23: the extra `vercelAIIntegration({recordInputs, recordOutputs})` looks obsolete, and the custom `flush` may be. |
| `github-harness-flue` (2026-09-23) | `examples/background/js-flue` | About 300 lines of OpenTelemetry glue in `src/sentry.ts`. Re-check how much `createFlueInstrumentation` now covers. The `flue.tool.call.*` rewrite was fixed upstream ([withastro/flue#748](https://github.com/withastro/flue/pull/748), 2026-09-22). `review.yml` runs `npm ci` with only a pnpm lockfile. |
| `slack-agent-eve-otel` (2026-09-23) | Retired | JS has an SDK, so the "OTel only, no SDK" route belongs where it is the real baseline: the Go and Rust cells. Its README is stale in six places, and its logs never reach Sentry. |
| `mistral-support` (2026-11-18) | Stays at its path, outside the matrix | Linked from the sentry.io Mistral cookbook page. Held to the ledger lint and the shared checks. Its hand-written agent and tool spans are the JS raw-client gap. |
| `software-factory` | `coding-factory` row | Owned by the factory work. |
| `dashboards/llm-spend-per-user.sh` | Stays | Not an example. It works against any project. |

Each old directory keeps a one-line README pointing to its new path, because sentry.io links to these paths (code search of `getsentry/static-sites` and `getsentry/marketing-sites`, 2026-12-05):

| sentry.io page | Links to |
| --- | --- |
| Cookbook: *Instrument Flue agents with Sentry* | `github-harness-flue` |
| Cookbook: *Send eve agent traces to Sentry* | `slack-agent-eve` |
| Cookbook: *Monitor AI agent spend with dashboards and alerts* | `dashboards/` |
| Cookbook: *Monitor a Mistral Support Agent With Sentry* | `mistral-support` (not moving) |
| Blog: *Agent tracing use cases* | `dashboards/` |

The stubs stay until those pages link to the new paths. The link changes are drafted with each migration and opened in those repos only with the owner's OK. The root README is rewritten from the generated ledger table. It currently says "three" demos in six places; there are five.

## Seed backlog

B1, B2… and P1, P2… are labels local to this document: B for backlog items, P for product decisions.

From the [audit](research/2026-12-04/audit.md) of the six current apps (80 items) and the SDK research. The audit read the apps' locked versions, mostly `@sentry/node` 11.0.0, so every item marked "re-check" is verified against the then-current release during migration.

| # | Item | Class | Owner | Apps affected / evidence | Next step |
| --- | --- | --- | --- | --- | --- |
| B1 | No way to set an agent name for AI SDK or raw-client calls | sdk → product | sentry-javascript, sentry-python | All 6 apps. JS [#20041](https://github.com/getsentry/sentry-javascript/issues/20041) declined (2026-10-30). | Decision P11 |
| B2 | Conversation id never reaches errors or logs | sdk | sentry-javascript, sentry-python | 4 apps copy it by hand | Decision P3, then a draft issue for both SDKs |
| B3 | What one conversation is differs in every app | app + product | this repo | 5 apps, 5 definitions | Per-row rules in the contracts. Decision P1. |
| B4 | Subagent work rolls up to the root conversation by hand | framework + product | withastro/flue, eve | 2 of 2 apps with subagents | Decision P2 |
| B5 | Hand-written tool loops get no agent or tool spans | sdk | sentry-javascript, sentry-python | mistral-support; every plain PHP span | Draft issue: a small public helper for agent and tool spans |
| B6 | The MCP client side is untraced in every SDK | sdk | sentry-javascript, sentry-python | `mcp` row | Draft issue |
| B7 | Errors not captured: `streamText` resolves instead of throwing, error boundaries, frameworks reporting failures as events | sdk / framework | sentry-javascript, withastro/flue | 3 apps | Re-check on 11.23 during migration |
| B8 | Flue needs about 300 lines of glue, including hand-filtering 7 integrations to avoid double counting | sdk | sentry-javascript | github-harness-flue | Re-check with `createFlueInstrumentation` |
| B9 | eve: spans lost without a hand-written flush | sdk | sentry-javascript | slack-agent-eve (989 spans made, 0 sent) | Re-check on 11.23 |
| B10 | Laravel emits deprecated `gen_ai.evaluate` and ignores `ClassificationFailed` | sdk | sentry-laravel | `classifier/laravel-ai-classify` | Draft issue. Decision P5. |
| B11 | Laravel tool and embeddings spans stay open on failure; tokens sometimes missing | sdk | sentry-laravel | [#1287](https://github.com/getsentry/sentry-laravel/pull/1287), [#1153](https://github.com/getsentry/sentry-laravel/issues/1153) | Track; already filed |
| B12 | The `decide` message schema in conventions forbids the key the SDKs and UI need | product | sentry-conventions | All classifier cells | Decision P9 |
| B13 | Classifier label and confidence can't be searched | product | sentry-conventions, product | All classifier cells | Decision P10 |
| B14 | No retrieval or vector-database span convention | product | sentry-conventions | All rag cells | Decision P6 |
| B15 | Go, Rust and plain PHP have no AI instrumentation | sdk | sentry-go, sentry-rust, sentry-php | Their cells are the acceptance targets | Cells first, then draft issues from their ledgers |
| B16 | Rust `sentry-opentelemetry` does not map `gen_ai` ops | sdk | sentry-rust | `rust-*` cells use OTLP instead | Draft issue |
| B17 | The OTLP route for agent tracing is undocumented for Go and Rust | product (docs) | sentry docs | Agents getting-started page (2026-11-23) | Decision P12 |
| B18 | Python: TypeSafe integration is opt-in, and no decide spans for OpenAI decisions or pydantic-ai decisions | sdk | sentry-python | `classifier/python-typesafe` | Draft issue |
| B19 | Mastra scorers (LLM-as-judge) are dropped | sdk | sentry-javascript | `multi-agent/js-mastra` | Draft issue |
| B20 | Rig sends `gen_ai.usage.reasoning_tokens`, not the current `reasoning.output_tokens` | framework | 0xPlaygrounds/rig | `background/rust-rig` | Draft issue |
| B21 | Conversations User column reads the earliest span only | product | product | 4 apps set the user early by hand | Decision P4 |
| B22 | Cost uses the served model alias, not the requested model | product | product | software-factory (about 4× the real bill) | Decision P13 |
| B23 | A library imported before `init` is silently untraced, with only a debug log | sdk | sentry-javascript | Any ESM app with a static import | Draft issue: warn at info level |
| B24 | 27 stale or wrong statements in this repo's docs and comments | app | this repo | Audit list | Fixed by the migration |
| B25 | `Sentry.eveInstrumentation()` records Slack DMs, overriding eve's audience rule | sdk | sentry-javascript | `channel-bot/js-eve` | Closed: eve 1.14 and later keep their own rule in production |
| B26 | Only JS can decide content capture per call; Python 3.x removed the switch, PHP and Laravel have none | sdk | sentry-python, sentry-php, sentry-laravel | Privacy pattern 2's second cell | Draft issue |
| B27 | No masking hook for AI content in any SDK; Python 3.0 removed `EventScrubber` | sdk | all SDKs | Privacy pattern 4 | Draft issue |
| B28 | Tool results are re-sent as the next model call's input, so "record prompts, not tool results" can't be set | sdk / framework | sentry-javascript, sentry-python | Privacy pattern 7 | Draft issue |
| B29 | The data-scrubbing settings page has no spans option, and the AI agents privacy doc misses JWTs, the MCP switches and the JS per-call functions | product (docs) | product, sentry docs | Privacy patterns 4 and 5 | Decision P16 |
| B30 | Vercel Board carries no trace context between lead and worker agents | framework | vercel (Board) | `multi-agent/js-board` | Draft issue once the cell exists |
| B31 | emulate has no embeddings route | app (tooling) | this repo | All `rag` cells | Custom emulator in the checker; offer it upstream later |

## Product and conventions decisions

Questions only Sentry product or conventions owners can settle. The contracts carry a provisional answer, at **pending** level, so no cell blocks on these. The generated `decisions.md` will list the cells each one affects.

| # | Question | Provisional answer in the contracts |
| --- | --- | --- |
| P1 | What counts as one conversation for each agent type? | chat and rag: chat session · channel-bot: platform thread · background: one run · mcp: one client run |
| P2 | Do subagents share the orchestrator's conversation? | Yes. Both apps with subagents wanted this. |
| P3 | Should errors and logs carry the conversation id, and under which key? | Yes: `gen_ai.conversation.id`, as a tag on errors and as an attribute on logs |
| P4 | Should the Conversations User column read the user from any span in the conversation, not only the earliest? | Not asserted, at pending level |
| P5 | `gen_ai.evaluate` is still emitted by Laravel and by Python 2.x | Contracts require `decide`. Laravel lists it as an expected failure. |
| P6 | How should retrieval appear: the memory span, a new op, or a database span? | Either the memory span or a database span passes |
| P7 | Is "sibling `invoke_agent` spans" the official shape of a handoff, now that `gen_ai.handoff` is deprecated? | Yes. A handoff span is allowed, not required. |
| P8 | Should token usage be on agent spans too? The SDKs disagree. | Advice-level check only |
| P9 | Which `decide` message shape is right: the conventions schema or `type: "evaluation"`? | Accept what the UI renders |
| P10 | Should a decision's label and confidence be searchable attributes? | Not asserted |
| P11 | Should `gen_ai.function_id` (AI SDK `functionId`) fill the agent name when no agent exists? | Agent spans must have `gen_ai.agent.name`. The AI SDK cells list this as an expected failure. |
| P12 | Is OTLP a supported route for agent tracing from Go and Rust? | Treated as baseline for those columns |
| P13 | Should cost use the requested model or the served one? | Not asserted |
| P14 | Should a failed tool that the agent recovers from also be an issue? | Span error required; error event not required |
| P15 | Should every SDK use the same content default? Laravel 4.x and OpenTelemetry record none; JS, Python and Laravel 5.0 record all. | Cells state their setting explicitly; not asserted |
| P16 | Should data scrubbing offer span attributes in its settings page, and should the agents privacy doc cover the per-call and MCP options? | Live runs check server scrubbing; not asserted in CI |

## Plan

| Wave | Delivers | Done when |
| --- | --- | --- |
| **W0: system** | `tools/checker` (receiver, emulate setup, the embeddings emulator, `doctor`, evaluator, ledger lint and report); CI jobs; machine-readable contracts with `contracts.md` generated from them | The checker runs `chat/js-ai-sdk` against emulate in CI with results matching a manual read of the same capture; one live run of it passes; the ledger lint fails on an unmarked line; the root table is generated |
| **W1: migrate JS** | `chat/js-ai-sdk`, `channel-bot/js-eve`, `background/js-flue`; retire `slack-agent-eve-otel`; drafted sentry.io link changes | Each passes its contract or lists expected failures with ledger entries; its privacy patterns pass; each README records a passing live run |
| **W2: Python, Laravel, classifiers, multi-agent** | 7 cells: `chat` python and laravel, `multi-agent` js and python, `classifier` js, python and laravel | Same as W1 |
| **W3: rag, mcp, queued, plain PHP, Board** | 8 cells: `rag` ×3, `mcp` js and python, `background` laravel and php, `multi-agent/js-board` | Same, plus the MCP reference client in `tools/checker/mcp-client/` |
| **W4: Go and Rust** | 5 cells: `chat`, `background` and `mcp` in Go; `background` and `mcp` in Rust | Same, plus OTLP capture verified on real Go and Rust output |
| **W5: .NET and Ruby (proposed)** | 4 cells: `chat` and `multi-agent` in .NET; `chat` and `background` in Ruby | Same as W1 |

W0 is the next step after this review. Each wave ends with the generated ledger table and the draft upstream issues for the owner to review before anything is filed.

## Risks

- **emulate is a 0.x Vercel Labs project.** A minor release can break the API. The checker pins an exact version, and the weekly `latest` run shows breakage. If it is abandoned, the fallback is the recorder from the first draft.
- **Scripted replies are not real model output.** A framework change that only shows up with a real model is caught by the live run, not CI. Mitigation: a live run before each cell lands and after each SDK major.
- **Some APIs can't be pointed at emulate.** If a framework hard-codes an API host, the cell needs a workaround, recorded in its README, or it becomes `live-only`.
- **Vercel Board is experimental.** It can change or be withdrawn. The cell is cheap to drop.
- **Breadth.** 23 cells in 6 languages need upkeep. The weekly latest-versions run catches breakage early. A cell that stays broken for a month is cut from the matrix rather than left red.
- **Old demo paths break outside links.** Mitigated by the stub READMEs.
- **Pending decisions could stay pending.** The checks report but never fail, so the matrix ships anyway. The cost is that P3-type gaps stay worked around.

## Decisions taken

Recorded 2026-12-05.

1. **The matrix and the system are approved** by the repo owner, including: emulate in CI, live-only cells, the Board cell, the seven privacy patterns, and `dotnet` and `ruby` as proposed W5 columns.
2. **`mistral-support` stays at its path, outside the matrix.** It is held to the ledger lint and the shared contract checks, and keeps its own CI workflow (`.github/workflows/mistral-support.yml`). Why:
   - The live sentry.io cookbook page *Monitor a Mistral Support Agent With Sentry* (published 2026-10-06, source in `getsentry/static-sites` and `getsentry/marketing-sites`) links to `tree/main/mistral-support`. Moving or reworking it would break that page or make it describe code that no longer exists.
   - Nothing in the `mistralai` GitHub org links to this repo (code search, 2026-12-05).
   - Its hand-written agent and tool spans stay useful as the JS raw-client gap; the PHP and Go cells show the same gap in other languages.
3. **Live runs use the Sentry org `sentry-developer-experience`** and credentials kept in 1Password or a local `.env`, as the current demos do. No GitHub repo secrets exist (checked 2026-12-05), so live runs are local for now. Details in [`checker.md`](system/checker.md#3-live-mode).
