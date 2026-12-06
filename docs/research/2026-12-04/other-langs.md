# Sentry agent tracing for Laravel, plain PHP, Go and Rust (checked 2026-12-04)

How to read this:
- **VERIFIED**: the claim matches the source.
- **CORRECTED**: the claim was partly wrong, and the right version is given.
- **NOT FOUND**: nothing in the sources supports it.

Every claim has a date. Star and download counts were read on 2026-12-04/05 from the GitHub API and Packagist.

## Summary

- **Laravel** is the only one of the four with automatic agent tracing. It has shipped since sentry-laravel 4.27.0 (2026-07-15). The docs still call it beta.
- **Plain PHP** has no AI integration and no helper API. You write the `gen_ai.*` spans yourself. The SDK's only AI-specific code serializes them in a different format, and the `data_collection` option controls what they include.
- **Go and Rust** have no `gen_ai` support in their Sentry SDKs. Both can reach Sentry's Agents views without Sentry-specific AI code: an agent library emits OpenTelemetry (OTel) `gen_ai` spans, and they are sent over OTLP (the OpenTelemetry protocol) to the project's OTLP endpoint. Relay, Sentry's ingest service, turns `gen_ai.operation.name` into the span op `gen_ai.<operation>` and fills in `gen_ai.operation.type`.
- **Spotlight cannot receive OTLP.** It only accepts Sentry envelopes. A checker built on Spotlight will not see Go or Rust examples that export over OTLP.

---

## Laravel

| Claim | Status | Evidence (date) |
|---|---|---|
| `laravel/ai` instrumentation shipped in sentry-laravel 4.27.0 (2026-07-15) | **VERIFIED** | [4.27.0 release](https://github.com/getsentry/sentry-laravel/releases/tag/4.27.0), published 2026-07-15. It adds tracing of agent calls, chats, tool calls and embeddings through [PR #1147](https://github.com/getsentry/sentry-laravel/pull/1147), merged 2026-07-01. |
| A conversation ID API arrived in 4.29.0 | **VERIFIED** | [4.29.0 release](https://github.com/getsentry/sentry-laravel/releases/tag/4.29.0), published 2026-10-08, adds `Integration::setConversationId()` through [PR #1193](https://github.com/getsentry/sentry-laravel/pull/1193), merged 2026-10-08. Agents that remember conversations get the ID set automatically. |
| PR #1181 makes 4.29.0 emit `gen_ai.evaluate` spans for `laravel/ai` classifications | **VERIFIED** | [PR #1181](https://github.com/getsentry/sentry-laravel/pull/1181) ("Jev Integration", the roll-up of a 5-PR classification stack) was merged 2026-10-08 11:37 UTC. It shipped in [4.29.0](https://github.com/getsentry/sentry-laravel/releases/tag/4.29.0), released the same day at 12:35 UTC, alongside #1182 and #1199. `ClassificationIntegration.php` sets op `gen_ai.evaluate` and `gen_ai.operation.name=evaluate`, and listens for `Classifying`, `Classified` and `ProviderFailedOver` ([source](https://github.com/getsentry/sentry-laravel/blob/master/src/Sentry/Laravel/Features/ClassificationIntegration.php)). It needs `laravel/ai` 1.0 or later and is switched by the `tracing.gen_ai_evaluate` option. |
| Fix PR #1287 is open | **VERIFIED**: open, created 2026-12-04 | [PR #1287](https://github.com/getsentry/sentry-laravel/pull/1287), "fix(ai): Finish tool and embeddings spans when they fail". It adds listeners for `ToolFailed` and `EmbeddingsFailed`. Without it, those spans are never finished and the parent span is not restored. It resolves [issue #1257](https://github.com/getsentry/sentry-laravel/issues/1257), opened 2026-11-19. |
| Issue #1153 is a token problem | **VERIFIED**: still open | [Issue #1153](https://github.com/getsentry/sentry-laravel/issues/1153), "Token attributes not captured in practice", opened 2026-07-31 with labels Bug, Laravel and Spans. It reports that `gen_ai.usage.*` is sometimes missing from client spans, with the trigger unknown. [PR #1165](https://github.com/getsentry/sentry-laravel/pull/1165), merged 2026-09-23 and shipped in 4.28.0, added support for the `laravel/ai` 1.0 token properties, but the issue was not closed. |
| Latest release | **VERIFIED** | The latest stable is [4.31.0](https://github.com/getsentry/sentry-laravel/releases/tag/4.31.0), released 2026-11-19, which bundles sentry-php 4.38.0. [5.0.0-beta1](https://github.com/getsentry/sentry-laravel/releases/tag/5.0.0-beta1), released 2026-11-18, removes `send_default_pii`. Its `data_collection` defaults collect more, including `gen_ai` inputs and outputs, unless you turn that off. |

### What the integration emits

From [`AiIntegration.php`](https://github.com/getsentry/sentry-laravel/blob/master/src/Sentry/Laravel/Features/AiIntegration.php) (last commit 2026-11-17) and the files under `Features/Ai/`:

- **`gen_ai.invoke_agent`**, origin `auto.ai.laravel`. It comes from the `PromptingAgent`, `StreamingAgent`, `AgentPrompted`, `AgentStreamed` and `AgentFailed` events. Attributes:
  - `gen_ai.operation.name=invoke_agent`, `gen_ai.agent.name`, `gen_ai.request.model` and `gen_ai.provider.name`
  - `gen_ai.request.temperature` and `gen_ai.request.max_tokens`
  - `gen_ai.tool.definitions` and `gen_ai.response.streaming`
  - `gen_ai.input.messages`, `gen_ai.system_instructions` and `gen_ai.output.messages`, only when data collection allows
  - `gen_ai.response.model`
- **`gen_ai.chat`** has one span per LLM HTTP request. It comes from Laravel HTTP client `ResponseReceived` and `ConnectionFailed` events matched against provider URLs. For a custom provider, set `ai.providers.<key>.url`. Attributes: agent name, provider, model, tool definitions, `gen_ai.response.finish_reasons`, and input and output messages.
- **`gen_ai.execute_tool`** carries `gen_ai.tool.name`, `gen_ai.tool.type`, `gen_ai.tool.description` and `gen_ai.agent.name`. It also carries `gen_ai.tool.call.arguments` and `gen_ai.tool.call.result` when data collection allows.
- **`gen_ai.embeddings`** carries the model, provider, `gen_ai.embeddings.input` and input tokens.
- **`gen_ai.evaluate`** covers classifications.
- **Token attributes** ([`AiSpanDataBag.php`](https://github.com/getsentry/sentry-laravel/blob/master/src/Sentry/Laravel/Features/Ai/AiSpanDataBag.php)): `gen_ai.usage.input_tokens`, `.output_tokens`, `.total_tokens`, `.input_tokens.cached`, `.input_tokens.cache_write` and `.output_tokens.reasoning`.
- **`gen_ai.conversation.id`** comes from [`AiConversationTracker`](https://github.com/getsentry/sentry-laravel/blob/master/src/Sentry/Laravel/Features/Ai/AiConversationTracker.php) and is attached to every `gen_ai` span in the trace.
- **Switches** in [`config/sentry.php`](https://github.com/getsentry/sentry-laravel/blob/master/config/sentry.php), all on by default: `tracing.gen_ai`, `gen_ai_invoke_agent`, `gen_ai_chat`, `gen_ai_execute_tool`, `gen_ai_embeddings` and `gen_ai_evaluate`. Each has a matching `SENTRY_TRACE_GEN_AI_*_ENABLED` environment variable.

### Setup, from the docs ([Laravel agent tracing](https://docs.sentry.io/platforms/php/guides/laravel/agent-tracing/), updated 2026-11-20, marked "currently in Beta")

- **Requirements:** sentry-laravel 4.27.0 or later (4.29.0 or later for classifications), Laravel 12 or later, `laravel/ai` installed, and tracing on with `SENTRY_TRACES_SAMPLE_RATE=1.0`. Once those hold, the integration is on with no code.
- **Manual steps:**
  - For conversation grouping, the agent must implement `Conversational` with `RemembersConversations`, and you pass `conversationId` to `continue()`.
  - Call `Integration::setConversationId()` for classifications, or for AI calls that span several requests.
  - **CLI and other non-HTTP entry points need you to wrap the agent call in a transaction.**
- **Prompts and outputs:** they are treated as PII and are off by default. Turn them on with `SENTRY_SEND_DEFAULT_PII=true` or `data_collection.gen_ai.inputs/outputs`.

### What `laravel/ai` is

- First-party Laravel package, "Laravel AI SDK" ([repo](https://github.com/laravel/ai)).
- Repo created 2025-12-17. Latest release [v1.5.0](https://github.com/laravel/ai/releases/tag/v1.5.0), 2026-12-02.
- 1,298 stars and 17.4M Packagist installs, about 4.2M a month. Requires PHP 8.3 and Laravel 12 or 13.
- Features ([docs](https://laravel.com/docs/12.x/ai-sdk)):
  - agent classes made with `make:agent`, tools made with `make:tool`, and provider tools (WebSearch, WebFetch, FileSearch)
  - structured output (`HasStructuredOutput`), streaming (SSE and the Vercel AI SDK protocol), and broadcasting
  - conversations through `Conversational` and `RemembersConversations`, stored in database tables
  - queued agents with `->queue()`, agent middleware, failover, and fakes for tests
  - embeddings with pgvector helpers, reranking, images, text-to-speech and speech-to-text, files and vector stores
- **MCP: yes.** `McpTool` and `McpServerTool` arrived in [PR #655](https://github.com/laravel/ai/pull/655), and `laravel/mcp` ^1.0 is a suggested package ([composer.json](https://github.com/laravel/ai/blob/main/composer.json)).
- Events cover each step, including `ToolApprovalRequested`, `StepCompleted` and `AgentFailedOver` ([src/Events](https://github.com/laravel/ai/tree/main/src/Events)). Sentry listens to only some of them.

### Agent types that fit Laravel

1. **Web chat inside the app.** A controller calls a `Conversational` agent that has tools. The agent spans sit under the `http.server` transaction next to the DB, cache and HTTP spans, and the conversation ID is set automatically. This is the strongest example, because the app's normal tracing and the AI spans show up in the same trace.
2. **Queued background agent.** `->queue()` or a job runs the agent under a queue transaction, for example triage or summarizing a record. It shows trace propagation from the request to the job, and `setConversationId()` when one conversation spans several requests or jobs.
3. Optional:
   - a classification endpoint to show `gen_ai.evaluate`
   - an agent that uses an MCP server through `laravel/mcp`
   - an artisan command agent, which shows the "wrap it in a transaction" step

---

## Plain PHP (sentry-php)

| Claim | Status | Evidence (date) |
|---|---|---|
| `gen_ai` span support since 4.29.0, using span v2 | **CORRECTED** | [4.29.0](https://github.com/getsentry/sentry-php/releases/tag/4.29.0), released 2026-06-29, only changes how spans with op `gen_ai.*` are serialized. [PR #2141](https://github.com/getsentry/sentry-php/pull/2141), merged 2026-06-29, sends them as a separate span v2 item inside the transaction envelope ([`TransactionItem.php`](https://github.com/getsentry/sentry-php/blob/master/src/Serializer/EnvelopItems/TransactionItem.php)). It adds no instrumentation and no AI API. |
| `data_collection` option in 4.33.0 | **VERIFIED** | [4.33.0](https://github.com/getsentry/sentry-php/releases/tag/4.33.0), released 2026-10-05, through [PR #2227](https://github.com/getsentry/sentry-php/pull/2227), merged 2026-10-05. It includes `gen_ai: {inputs, outputs}` ([`functions.php`](https://github.com/getsentry/sentry-php/blob/master/src/functions.php)). |
| Latest release | **VERIFIED** | [4.39.0](https://github.com/getsentry/sentry-php/releases/tag/4.39.0), released 2026-12-01. [5.0.0-beta2](https://github.com/getsentry/sentry-php/releases/tag/5.0.0-beta2), released 2026-11-19. |
| Library integration (openai-php/client and others) | **NOT FOUND** | A code search of sentry-php finds `gen_ai` only in the data collection options, `functions.php` and `TransactionItem.php`. "openai" appears only in a test. There is no plain PHP agent tracing page on docs.sentry.io: the sitemap has only the Laravel one, and [Agents getting started](https://docs.sentry.io/product/agents/getting-started/) (updated 2026-11-23) lists PHP only as Laravel. |
| Helper API for `gen_ai` spans | **NOT FOUND** | You use `\Sentry\startSpan`/`SpanContext` with op `gen_ai.*`, following the same attributes as the [Python manual-instrumentation page](https://docs.sentry.io/platforms/python/agent-tracing/manual-instrumentation/). Note that [docs.sentry.io/platforms/php/agent/](https://docs.sentry.io/platforms/php/agent/) is about the **PHP Agent daemon**, a local process that forwards envelopes, not about AI agents. |

The OTLP route for PHP:
- [PHP OTLP integration](https://docs.sentry.io/platforms/php/integrations/otlp/) (sentry-php 4.23.0 or later, page updated 2026-07-07) exports OpenTelemetry SDK spans to Sentry's OTLP endpoint.
- It cannot be used together with Sentry tracing.

### PHP libraries (read 2026-12-04)

| Library | Stars | Packagist total, monthly | Latest | Native OTel `gen_ai` spans? | Own observability hooks |
|---|---|---|---|---|---|
| [openai-php/client](https://github.com/openai-php/client) | 5,835 | 41.7M, 3.37M | v0.22.0 (2026-10-31) | No. The code has no `gen_ai` and no OTel. | None in core. The official OTel contrib [`open-telemetry/opentelemetry-auto-openai-php`](https://packagist.org/packages/open-telemetry/opentelemetry-auto-openai-php) (0.3.1, 2026-09-02) exists, but it emits **`openai.*` attributes, not `gen_ai.*`** ([source](https://github.com/open-telemetry/opentelemetry-php-contrib/tree/main/src/Instrumentation/OpenAIPHP)), so Sentry would not count it as AI. |
| [prism-php/prism](https://github.com/prism-php/prism) | 2,431 | 9.1M, 0.96M | v0.103.0 (2026-11-07) | No. A code search finds no `gen_ai`, `opentelemetry` or `telemetry`. | Community bridge [particle-academy/prism-opentelemetry](https://packagist.org/packages/particle-academy/prism-opentelemetry) (v0.7.0, about 450 installs). The `prism-php/opentelemetry` package does not exist on Packagist. |
| [neuron-core/neuron-ai](https://github.com/neuron-core/neuron-ai) (the `inspector-apm/neuron-ai` repo now redirects here) | 2,190 | 1.84M, 0.30M | 4.1.31 (2026-12-01) | No | Yes, through its own [observability events](https://docs.neuron-ai.dev/agent/observability.md): `ObservabilityEvent` subclasses such as `InferenceStop`, listeners matched by class, and a PSR-14 dispatcher through `setEventDispatcher()`. It ships `InspectorSubscriber` (Inspector.dev) and `LogListener`. These events could feed a small Sentry span adapter. |
| [LLPhant/LLPhant](https://github.com/LLPhant/LLPhant) | 1,719 | 0.64M, 48k | 1.10.12 (2026-11-18) | No | None found |
| [symfony/ai](https://github.com/symfony/ai) | 1,254 | `symfony/ai-agent` 2.13M, 0.47M | v1.0.0-BETA1 (2026-10-26) | No. A code search finds no `gen_ai`. | Symfony profiler integration. OTel appears only in the MCP bundle docs. |

### Agent types that fit plain PHP

Every one of these needs hand-written spans, so plain PHP should carry the "this is the span contract" example.

1. **CLI agent loop with openai-php/client**, using manual `gen_ai.invoke_agent`, `gen_ai.chat` and `gen_ai.execute_tool` spans. It is the most-installed client and shows the minimum Sentry needs.
2. **Neuron AI agent with a small listener** that maps `ObservabilityEvent`s to Sentry spans. Neuron is the most popular PHP agent framework outside Laravel that has hooks. Only worth doing if a second PHP example is wanted.

---

## Go

| Claim | Status | Evidence (date) |
|---|---|---|
| getsentry/sentry-go#1057 is closed, and why | **VERIFIED**: closed as "not planned" on 2025-07-17 | [Issue #1057](https://github.com/getsentry/sentry-go/issues/1057), "Add Agent Monitoring Support", asked for openai-go OTel spans. The maintainer said to ask openai-go for OTel instrumentation, or to wrap calls in custom spans by hand. |
| Any `gen_ai` or OTel `gen_ai` work in sentry-go now | **NOT FOUND** in sentry-go itself | The releases up to [v0.50.0](https://github.com/getsentry/sentry-go/releases/tag/v0.50.0) (2026-10-08) and [v1.0.0-alpha.1](https://github.com/getsentry/sentry-go/releases/tag/v1.0.0-alpha.1) (2026-10-19) have no `gen_ai` items. Go is not on [Agents getting started](https://docs.sentry.io/product/agents/getting-started/), updated 2026-11-23. Related: [issue #1311](https://github.com/getsentry/sentry-go/issues/1311) (2026-06-02, closed 2026-06-12) is a user who sent **adk-go `gen_ai` spans through `sentryotlp`** and saw `invoke_agent`/`execute_tool` arrive with `span.op=default`. The UI bug behind it was moved to [getsentry/sentry#117522](https://github.com/getsentry/sentry/issues/117522), closed 2026-09-03. Relay fixed op inference in [relay#6307](https://github.com/getsentry/relay/pull/6307) (merged 2026-08-14) and [relay#6474](https://github.com/getsentry/relay/pull/6474) (merged 2026-10-06). |
| sentry-go has an OTel bridge or exporter | **VERIFIED** | `sentryotlp.NewTraceExporter(ctx, dsn)` in [`otel/otlp/span_exporter.go`](https://github.com/getsentry/sentry-go/blob/master/otel/otlp/span_exporter.go) wraps `otlptracehttp` and derives the endpoint from the DSN. The old `NewSentrySpanProcessor` was removed in v0.47.0 ([PR #1307](https://github.com/getsentry/sentry-go/pull/1307), 2026-06-09). [Docs](https://docs.sentry.io/platforms/go/tracing/instrumentation/opentelemetry/) (2026-07-07): sentry-go v0.45.0 or later, Go 1.25 or later, otel v1.43 or later, no beta label. Because it sends OTLP, `gen_ai.*` attributes arrive unchanged and Relay maps them. |
| Latest sentry-go | **VERIFIED** | v0.50.0 (2026-10-08). Prerelease v1.0.0-alpha.1 (2026-10-19). |

### Go libraries (read 2026-12-04)

| Library | Stars | Native OTel `gen_ai`? | Evidence (date) |
|---|---|---|---|
| [google/adk-go](https://github.com/google/adk-go) | 9,045 | **Yes** | v2.9.0 (2026-12-01). `internal/telemetry` emits these spans (fixture [span_only-otel_semconv_1_44.json](https://github.com/google/adk-go/blob/main/internal/telemetry/functionaltest/testdata/toolcall/span_only-otel_semconv_1_44.json), last telemetry commit 2026-12-03): `invoke_workflow`; `invoke_agent` (agent name and description, conversation ID); `generate_content` (provider, model, input and output messages, system instructions, finish reasons, input, output, cache-read and reasoning tokens); `execute_tool` (tool name, call ID, arguments, result). Relay turns `generate_content` into op `gen_ai.generate_content`, and because the span has a model it gets `operation.type=ai_client` ([relay `ai.rs`](https://github.com/getsentry/relay/blob/master/relay-event-normalization/src/normalize/span/ai.rs)). |
| [anthropics/anthropic-sdk-go](https://github.com/anthropics/anthropic-sdk-go) | 1,259 | **Yes, on by default** | "add native support for OpenTelemetry tracing" in the [CHANGELOG](https://github.com/anthropics/anthropic-sdk-go/blob/main/CHANGELOG.md), near 1.81.0 (2026-10-14). Latest v2.18.0 (2026-12-03). It uses the global tracer provider; `option.WithoutOpenTelemetry()` or `ANTHROPIC_OPEN_TELEMETRY=false` turns it off. Attributes ([internal/telemetry/attributes.go](https://github.com/anthropics/anthropic-sdk-go/blob/main/internal/telemetry/attributes.go)): operation names `invoke_agent` and `execute_tool` from the tool runner, `gen_ai.conversation.id` (set with `option.WithOpenTelemetryConversationID`), input and output messages, tool name and ID, and input tokens. |
| [openai/openai-go](https://github.com/openai/openai-go) | 3,561 | **No** | A code search finds no `opentelemetry`. There is no `otelopenai` in [opentelemetry-go-contrib/instrumentation](https://github.com/open-telemetry/opentelemetry-go-contrib/tree/main/instrumentation), which only has `github.com`, `go.mongodb.org`, `google.golang.org`, `host`, `net` and `runtime`. **NOT FOUND.** |
| [cloudwego/eino](https://github.com/cloudwego/eino) | 13,774 | Not generically | Eino has callback handlers. [eino-ext/callbacks](https://github.com/cloudwego/eino-ext/tree/main/callbacks) offers apmplus, cozeloop, langfuse, langsmith and tls (Volcengine), which are vendor sinks. `tls/semconv` uses partly non-standard `gen_ai.*` names. `libs/acl/opentelemetry` only sets up providers. |
| [tmc/langchaingo](https://github.com/tmc/langchaingo) | 9,808 | No | v0.1.15 (2026-10-05). Callbacks only. A code search finds no OTel instrumentation. |
| [firebase/genkit](https://github.com/genkit-ai/genkit) (Go) | 6,697 for the whole repo | **Yes, opt-in plugin** | [`go/plugins/otelgenai`](https://github.com/genkit-ai/genkit/tree/main/go/plugins/otelgenai), first commit 2026-10-19: `chat <model>` and optional `execute_tool <name>` spans. |
| MCP: [modelcontextprotocol/go-sdk](https://github.com/modelcontextprotocol/go-sdk) (5,437) and [mark3labs/mcp-go](https://github.com/mark3labs/mcp-go) (9,285) | | No Sentry-compatible MCP spans | go-sdk has no OTel instrumentation; its docs only point to OTel for logging. mcp-go has an [`otel` adapter](https://github.com/mark3labs/mcp-go/tree/main/otel) (2026-11-27) that emits `mcp.<method>` and `tool.<name>` spans, not the `gen_ai` or Sentry MCP conventions. |

### Agent types that fit Go

1. **Headless worker or HTTP service on ADK-Go.** It exports through `sentryotlp.NewTraceExporter`, with no hand-written `gen_ai` code. It is Google's agent framework with the most complete native semconv, and someone already runs it against Sentry ([#1311](https://github.com/getsentry/sentry-go/issues/1311)).
2. **Agent loop with the anthropic-sdk-go tool runner**, as a CLI or queue consumer. The OTel spans are native, including `invoke_agent` and `execute_tool`. It shows the "SDK-native OTel, zero glue" path.
3. **MCP server in Go** (go-sdk or mcp-go). Tool spans need hand-written `gen_ai.execute_tool` spans, or the mcp-go adapter plus a mapping step. Include it only to show the manual path.

---

## Rust

| Claim | Status | Evidence (date) |
|---|---|---|
| sentry-rust has `gen_ai` support | **NOT FOUND** | A code search of `gen_ai` in getsentry/sentry-rust finds nothing (2026-12-04), and there is no issue or PR about agents or LLMs. Rust is not on [Agents getting started](https://docs.sentry.io/product/agents/getting-started/). |
| OTel integration (`sentry-opentelemetry` crate) | **VERIFIED**, with limits | The [`sentry-opentelemetry`](https://github.com/getsentry/sentry-rust/tree/master/sentry-opentelemetry) crate is a SpanProcessor that turns OTel spans into Sentry transactions and spans. It moved to OTel 0.32 in [0.49.0](https://github.com/getsentry/sentry-rust/releases/tag/0.49.0) (2026-07-29). **But** it sets the op to the span name ("TODO: infer this from OTEL span attributes") and copies the attributes in as span data ([processor.rs](https://github.com/getsentry/sentry-rust/blob/master/sentry-opentelemetry/src/processor.rs), 2026-07-28). Whether those spans land in the Agents view depends on Relay inferring the type from `gen_ai.operation.name`; I have not tested it. Another route: the [`sentry-tracing`](https://github.com/getsentry/sentry-rust/blob/master/sentry-tracing/README.md) layer honors a `sentry.op` span field, so hand-written `tracing` spans can set `gen_ai.*` ops directly. |
| Latest sentry-rust | **VERIFIED** | [0.49.6](https://github.com/getsentry/sentry-rust/releases/tag/0.49.6) (2026-11-16) |

### Rust libraries (read 2026-12-04)

| Library | Stars | Tracing |
|---|---|---|
| [0xPlaygrounds/rig](https://github.com/0xPlaygrounds/rig) | 9,388 | **Yes, `gen_ai` spans through the `tracing` crate, not the OTel API directly.** Latest rig-v0.47.2 (2026-12-02). Operations: `invoke_agent`, `chat` and `execute_tool` ([rig-agent telemetry.rs](https://github.com/0xPlaygrounds/rig/blob/main/crates/rig-agent/src/agent/telemetry.rs), 2026-11-16). Attributes ([rig-core telemetry](https://github.com/0xPlaygrounds/rig/blob/main/crates/rig-core/src/telemetry/mod.rs)): `gen_ai.agent.name`, `.provider.name`, `.request.model`, `.response.model`, `.response.id`, `.input.messages`, `.output.messages`, `.system_instructions`, `.tool.definitions`, `.tool.name`, `.tool.call.id`, `.tool.call.arguments`, `.tool.call.result`, `.usage.input_tokens`, `.usage.output_tokens`, `.usage.cache_read.input_tokens`, `.usage.cache_creation.input_tokens` and `.usage.reasoning_tokens` (the last is not the current semconv name). Its examples (`agent_with_tools_otel`) export through `tracing-opentelemetry` and the OTLP HTTP exporter to a collector ([examples/otel/config.yaml](https://github.com/0xPlaygrounds/rig/blob/main/examples/otel/config.yaml), which sends to Langfuse). |
| [modelcontextprotocol/rust-sdk](https://github.com/modelcontextprotocol/rust-sdk) (rmcp) | 4,195 | rmcp-v3.12.1 (2026-12-02). It uses `tracing` only for logs and one `#[instrument]` span on service setup ([service.rs](https://github.com/modelcontextprotocol/rust-sdk/blob/main/crates/rmcp/src/service.rs)). There are no per-request MCP or `gen_ai` spans and no OTel. |
| [64bit/async-openai](https://github.com/64bit/async-openai) | 2,042 | v0.43.0 (2026-11-01). A code search finds no `gen_ai` and no OTel spans. **NOT FOUND.** |

### Agent types that fit Rust

1. **CLI agent on Rig.** Use `tracing-opentelemetry` and `opentelemetry-otlp`, and point the exporter at the Sentry OTLP endpoint. The `gen_ai` spans are native, so there is no hand-written AI span code. CLI tools are idiomatic Rust.
2. **MCP server on rmcp**, with tool handlers wrapped in `tracing` spans that carry `sentry.op = "gen_ai.execute_tool"` (through sentry-tracing) or `gen_ai.*` OTel attributes. Rust is a common choice for MCP servers, but the spans are hand-written.

---

## Cross-cutting questions

### Does Sentry accept OTLP traces directly, and map `gen_ai` spans into the Agents views?

- **The endpoint exists: VERIFIED.**
  - URL: `https://o<org>.ingest.sentry.io/api/<project>/integration/otlp/v1/traces`
  - Header: `x-sentry-auth: sentry sentry_key=<public key>`
  - It can be set with `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT/HEADERS` ([OTLP traces](https://docs.sentry.io/concepts/otlp/direct/traces/), updated 2026-11-10).
  - Limits: span events are dropped, and span links and array attributes are stored but cannot be searched.
- **Status: NOT FOUND (no label).** Neither [concepts/otlp](https://docs.sentry.io/concepts/otlp/) nor the traces page says beta or GA. The closely related [Claude Platform → Sentry OTLP page](https://docs.sentry.io/concepts/otlp/direct/claude-platform/) (2026-10-22) is "open beta". It says those OTLP traces appear under **Explore > Agents** (Conversations, Traces, LLM Calls), which shows OTLP `gen_ai` traces do reach the Agents product.
- **Mapping: VERIFIED in code, not documented.**
  - Relay sets `op = "gen_ai.{gen_ai.operation.name}"` for OTLP spans ([relay-spans/src/op.rs](https://github.com/getsentry/relay/blob/master/relay-spans/src/op.rs), last changed 2026-10-06).
  - Relay infers `gen_ai.operation.type` (agent, tool, ai_client, handoff, memory), with `ai_client` whenever a model attribute is present ([normalize/span/ai.rs](https://github.com/getsentry/relay/blob/master/relay-event-normalization/src/normalize/span/ai.rs), [eap/ai.rs](https://github.com/getsentry/relay/blob/master/relay-event-normalization/src/eap/ai.rs)). It also computes costs and total tokens.
  - The Agents UI filters on `gen_ai.operation.type` ([agents/utils/query.tsx](https://github.com/getsentry/sentry/blob/master/static/app/views/insights/pages/agents/utils/query.tsx)).
- **What this means for Go and Rust:** examples can send `gen_ai` spans over OTLP without Sentry AI code. For Go, `sentryotlp` is just the exporter; for Rust, the plain `opentelemetry-otlp` exporter with the DSN-derived URL.
- **Docs gap:** [Agents getting started](https://docs.sentry.io/product/agents/getting-started/) (2026-11-23) lists Python, JS/Node, Laravel, Ruby and .NET. It does not offer OTLP, Go or Rust.

### Sentry Spotlight

- **Current version:** [@spotlightjs/spotlight 4.12.2](https://github.com/getsentry/spotlight/releases/tag/%40spotlightjs%2Fspotlight%404.12.2), released 2026-12-04. The previous one, 4.12.1, came out 2026-10-26.
- **How SDKs send to it:** the sidecar listens on port 8969 by default ([constants.ts](https://github.com/getsentry/spotlight/blob/main/packages/spotlight/src/server/constants.ts)). It takes **`POST /stream`** and **`POST /api/:id/envelope`**, which is the Sentry envelope format ([routes/stream/index.ts](https://github.com/getsentry/spotlight/blob/main/packages/spotlight/src/server/routes/stream/index.ts), 2026-09-13).
  - sentry-php has a `spotlight` option (`isSpotlightEnabled`/`getSpotlightUrl` in [Options.php](https://github.com/getsentry/sentry-php/blob/master/src/Options.php)). sentry-laravel's config has a commented-out `'spotlight' => env('SENTRY_SPOTLIGHT', false)`.
  - **sentry-go and sentry-rust have no Spotlight option (NOT FOUND by code search).** Pointing their DSN at the sidecar (`http://key@localhost:8969/0`) should work because `/api/:id/envelope` exists. That is my inference; I have not tested it.
- **It has no OTLP receiver.** The repo has no `otlp`, `otel` or `/v1/traces` route. **Go and Rust examples that export over OTLP cannot be captured by Spotlight.** A cross-language checker needs its own OTLP/HTTP receiver, or an OTel Collector with a file exporter, next to Spotlight. The other option is for those examples to use the native Sentry SDK transport.
- **Headless use and reading what it captured:**
  - `npx @spotlightjs/spotlight` (or the Docker image, `-p 8969:8969`) runs as a plain Node server.
  - `spotlight tail [errors|traces|logs|...] --format json` streams parsed envelopes as JSON ([cli/tail.ts](https://github.com/getsentry/spotlight/blob/main/packages/spotlight/src/server/cli/tail.ts)).
  - `GET /stream` is an SSE feed of parsed envelopes that supports `Last-Event-ID` replay. `GET /envelope/:id` returns the raw envelope bytes, and `POST /clear` resets the buffer.
  - `spotlight mcp` (stdio, or HTTP at `/mcp`) exposes the tools `search_errors`, `search_logs`, `search_traces` and `get_traces` ([mcp/mcp.ts](https://github.com/getsentry/spotlight/blob/main/packages/spotlight/src/server/mcp/mcp.ts)).
  - The [getting-started docs](https://spotlightjs.com/docs/getting-started/) describe no CI mode, but nothing in the CLI needs a UI. This is CLI-level evidence; I have not run it.

## Suggested picks

| Language | Pick 1 | Pick 2 | Pick 3, optional |
|---|---|---|---|
| Laravel | Web chat with `Conversational` agent and tools (auto-instrumented, conversation ID) | Queued background agent (`->queue()` or job) | Classification (`gen_ai.evaluate`) or artisan agent (manual transaction) |
| Plain PHP | openai-php/client CLI loop with manual `gen_ai` spans | Neuron AI plus a listener mapping its events to spans | |
| Go | ADK-Go worker or service, OTLP through `sentryotlp` | anthropic-sdk-go tool-runner CLI (native OTel) | MCP server (go-sdk) with manual tool spans |
| Rust | Rig CLI agent, OTLP | rmcp MCP server with `tracing` spans and `sentry.op` | |
