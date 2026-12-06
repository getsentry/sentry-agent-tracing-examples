# Sentry GenAI conventions + telemetry-contracts: research notes

Sources read:
- A. `~/src/sentry-conventions`, branch `main` (clean, in sync with `origin/main`), HEAD `1d6ef6053c37ffc67cdbd6c75b99590879eddb7b` (2026-11-20, "Merge commit '2a224ba…'"). Working tree read.
- B. `~/src/telemetry-contracts`, branch `main` (clean), HEAD `5b7fe56ef312b8970e0c6c096c6598f255ed2fc5` (2026-06-01, "Map known GenAI convention divergences").
- Sentry docs via the Sentry docs MCP (pages last updated 2026-11-04 to 2026-11-23).

Short answer:
- Sentry recognizes these span ops: `gen_ai.invoke_agent`, `gen_ai.create_agent`, `gen_ai.chat`, `gen_ai.generate_content`, `gen_ai.text_completion`, `gen_ai.embeddings`, `gen_ai.execute_tool`, `gen_ai.decide`, `gen_ai.extract`, and `gen_ai.memory.client`. The MCP ops are `mcp.server` and `mcp.notification.*`. `gen_ai.handoff`, `gen_ai.rerank`, `gen_ai.responses` and `gen_ai.evaluate` are deprecated.
- No convention covers retrieval or vector databases. The nearest is the memory span (`gen_ai.memory.client`).
- The conventions say how to sum tokens: token usage appears on both `invoke_agent` (as an aggregate) and the leaf LLM spans. To sum without double counting, filter to `gen_ai.operation.type:ai_client`. Cache and reasoning counts are subsets of the input and output totals.
- telemetry-contracts today only compares the Sentry and OTel convention files. It never looks at emitted spans. Its git history holds a removed runtime evaluator (span matcher + rule engine) that is a good seed, but receiving envelopes, building the span tree, and the new assertion kinds would all be new code.

---

## A1. GenAI span ops and operation names

### Span ops (`model/op/gen_ai.json`, `model/op/mcp.json`)

| Span op | Meaning | Status | Evidence |
|---|---|---|---|
| `gen_ai.invoke_agent` | Invocation of an agent to perform a task (whole agent run) | current | `model/op/gen_ai.json:35-36` |
| `gen_ai.create_agent` | Creation of an agent that can later be invoked | current | `model/op/gen_ai.json:69-70` |
| `gen_ai.chat` | Chat interaction with a model | current | `model/op/gen_ai.json:6-7` |
| `gen_ai.generate_content` | Content generation by a model | current | `:43-44` |
| `gen_ai.text_completion` | Text completion request | current | `:81-82` |
| `gen_ai.embeddings` | Embeddings generation | current | `:39-40` |
| `gen_ai.execute_tool` | Execution of a tool/function the model requested | current | `:24-25` |
| `gen_ai.decide` | Typed questions (boolean/choice/score) about a state (LLM-as-judge) | current | `:54-55` |
| `gen_ai.extract` | Typed field extraction from a state | current | `:58-59` |
| `gen_ai.memory.client` | Memory store/record operation | current | `:85-86` |
| `gen_ai.handoff` | Handoff between agents | **deprecated**, no replacement. Note: "Handoff information already lives in tool execution spans." | `:28-32` |
| `gen_ai.rerank` | Reranking | **deprecated**. Note: "Product does not support rerank spans. 'rerank' is not a recognized gen_ai.operation.name in OTel." | `:47-51` |
| `gen_ai.responses` | Responses API | **deprecated** → `gen_ai.chat` | `:73-78` |
| `gen_ai.evaluate` | — | **deprecated** → `gen_ai.decide` | `:62-66` |
| `ai.chat_completions.create.cohere`, `ai.embeddings.create.cohere` | legacy provider-specific ops | deprecated → `gen_ai.chat` / `gen_ai.embeddings` | `:10-21` |
| `mcp.server` | Request handled by an MCP server (tool call, resource read, prompt) | current | `model/op/mcp.json:6-7` |
| `mcp.notification.client_to_server` / `mcp.notification.server_to_client` | One-way MCP notifications | current | `model/op/mcp.json:10-15` |

Span name templates (`model/name/gen_ai.json`, `model/description/gen_ai.json`):
- Agent ops: `{{gen_ai.operation.name}} {{gen_ai.agent.name}}` (falls back to `pipeline.name`, then `function_id`, then the bare op name) (`model/name/gen_ai.json:9-16`).
- Inference ops: `{{gen_ai.operation.name}} {{gen_ai.request.model}}`. Tools: `execute_tool {{gen_ai.tool.name}}` (`model/name/gen_ai.json:30-47`, `model/description/gen_ai.json:49-51`).
- Memory: `{{gen_ai.operation.name}}` only (`model/name/gen_ai.json:63-64`).
- MCP server: `{{mcp.method.name}} {{gen_ai.tool.name|gen_ai.prompt.name}}`, for example `tools/call get-weather` (`model/name/mcp.json:9-16`).
- Note: the bare op `gen_ai` is also listed as an Inference op (`model/name/gen_ai.json:31`).

### `gen_ai.operation.name` well-known values (`model/attributes/gen_ai/gen_ai__operation__name.json`)
`chat`, `create_agent`, `create_memory`, `create_memory_store`, `decide`, `delete_memory`, `delete_memory_store`, `embeddings`, `evaluate` (deprecated in favor of `decide`, per changelog 0.27.0), `execute_tool`, `extract` (added 0.28.0), `generate_content`, `invoke_agent`, `search_memory`, `text_completion`, `update_memory`, `upsert_memory`. **`handoff` and `rerank` are not values.**

### `gen_ai.operation.type` (set by Sentry at ingest, not by SDKs) (`gen_ai__operation__type.json:10-35`)
This is the bucket the product filters and aggregates on: `agent` (invoke_agent + create_agent), `ai_client` (any LLM call, which includes `decide`/`extract`, per the docs), `tool` (execute_tool), `handoff`, `memory` (`gen_ai.memory.client`), `other` (processors, skill loading, guardrails). `is_in_otel: false`. "Added during ingestion based on span.op and gen_ai.operation.type."

## A2. Attributes we will assert on

How to read the columns:
- Scrubbing: the repo has no `pii` field any more. It was renamed to `apply_scrubbing` in sentry-conventions [#426](https://github.com/getsentry/sentry-conventions/pull/426) (commit `bb21c4ed`). Values are `auto` (scrubbed automatically), `manual` (needs your own scrubbing rules) or `never` (`schemas/attribute.schema.json:24-37`). Every `gen_ai.*` key below is `manual`.
- Deprecation `_status`: `backfill` means ingest copies the value to the new name. `normalize` means ingest moves it. `null` means deprecated with no automatic migration (`schemas/attribute.schema.json:143-146`).

| Attribute | Type | Status | OTel? | Aliases / notes | Where it belongs (docs) |
|---|---|---|---|---|---|
| `gen_ai.agent.name` | string | stable | yes | — | invoke_agent (SHOULD); chat & execute_tool under an agent (SHOULD) |
| `gen_ai.conversation.id` | string | stable (0.4.0) | yes | — | all AI spans in a session; set via `setConversationId()` |
| `gen_ai.operation.name` | string | stable | yes | enum above | **required on every gen_ai span**, set at span start |
| `gen_ai.request.model` | string | stable | yes | `ai.model_id`, `ai.model.id` | AI request spans MUST; pass the raw provider string |
| `gen_ai.response.model` | string | stable | yes | `ai.response.model` | AI request spans MUST ("required" in the docs table) |
| `gen_ai.provider.name` | string | stable (0.4.0) | yes | `ai.model.provider`, `gen_ai.system` | AI request spans MUST |
| `gen_ai.system` | string | **deprecated, normalize → `gen_ai.provider.name`** | yes | | — |
| `gen_ai.usage.input_tokens` | integer | stable | yes | `ai.prompt_tokens.used`, `gen_ai.usage.prompt_tokens`; **includes cached** | chat + invoke_agent |
| `gen_ai.usage.output_tokens` | integer | stable | yes | `ai.completion_tokens.used`, `gen_ai.usage.completion_tokens`; **includes reasoning** | chat + invoke_agent |
| `gen_ai.usage.total_tokens` | integer | stable | **no** (Sentry-only) | `ai.total_tokens.used`, `ai.usage.tokens`; = input + output | chat + invoke_agent |
| `gen_ai.usage.cache_read.input_tokens` | integer | stable | yes | subset of input | |
| `gen_ai.usage.cache_creation.input_tokens` | integer | stable | yes | | |
| `gen_ai.usage.reasoning.output_tokens` | integer | stable | yes | subset of output | |
| `gen_ai.usage.prompt_tokens` | integer | **deprecated, backfill → `input_tokens`** | | | |
| `gen_ai.usage.completion_tokens` | integer | **deprecated, backfill → `output_tokens`** | | | |
| `gen_ai.usage.input_tokens.cached` / `cache_read_input_tokens` | integer | **deprecated, backfill → `cache_read.input_tokens`** | | | |
| `gen_ai.usage.input_tokens.cache_write` / `cache_creation_input_tokens` | integer | **deprecated, backfill → `cache_creation.input_tokens`** | | | |
| `gen_ai.usage.output_tokens.reasoning` | integer | **deprecated, backfill → `reasoning.output_tokens`** | | | |
| `gen_ai.tool.name` | string | stable | yes | `ai.function_call`, `mcp.tool.name` | execute_tool (SHOULD); MCP server spans |
| `gen_ai.tool.call.arguments` | string (JSON) | stable | yes | `gen_ai.tool.input`, `ai.toolCall.args` | execute_tool |
| `gen_ai.tool.call.result` | string | stable | yes | `gen_ai.tool.output`, `gen_ai.tool.message`, `mcp.tool.result.content`, `ai.toolCall.result`, `anthropic.tool_result.content` | execute_tool |
| `gen_ai.tool.input` | | **deprecated, normalize → `tool.call.arguments`** | | | |
| `gen_ai.tool.output`, `gen_ai.tool.message` | | **deprecated, normalize → `tool.call.result`** | | | |
| `gen_ai.tool.type` | string | **deprecated (`_status: null`)**: "should no longer be set" | | | |
| `gen_ai.input.messages` | string (JSON) | stable | yes | `ai.texts`, `ai.prompt.messages`, `gen_ai.prompt`, `ai.prompt` | chat + invoke_agent; format `[{role, parts:[{type,content}]}]`; legacy `{role, content}` also accepted; part types `text`, `reasoning`, `tool_call`, `tool_call_response`; special shapes for decide/extract |
| `gen_ai.output.messages` | string (JSON) | stable | yes | `ai.response.toolCalls`, `ai.response.text` | one message per choice; on error, set only if partial output exists ("does not synthesize output for a failed operation") |
| `gen_ai.request.messages` | string | **deprecated, normalize → `input.messages`** | no | `ai.input_messages` | |
| `gen_ai.prompt` | string | **deprecated, backfill → `input.messages`** | | | |
| `gen_ai.response.text`, `gen_ai.response.tool_calls` | | **deprecated, normalize → `output.messages`** | | | |
| `gen_ai.request.available_tools` | | **deprecated, normalize → `gen_ai.tool.definitions`** | | | |
| `gen_ai.system.message` | | **deprecated, backfill → `gen_ai.system_instructions`** | | | |
| `gen_ai.function_id` | string | stable (0.5.0) | **no** | framework label (e.g. Vercel AI `functionId`) | used as an agent span-name fallback |
| `gen_ai.pipeline.name` | string | stable | **no** | `ai.pipeline.name`, `langchain.chain.name` | invoke_agent / chat / tool SHOULD "if relevant" |
| `error.type` | string | stable | yes | — | docs: set on failure along with span status ERROR |

Evidence: one JSON file per key in `model/attributes/gen_ai/` (`gen_ai__<key with . → __>.json`). For example: `gen_ai__system.json:11-14` (normalize), `gen_ai__usage__prompt_tokens.json:14-17` (backfill), `gen_ai__request__messages.json:11-14`, `gen_ai__tool__type.json` (`_status: null` + reason), `gen_ai__output__messages.json` additional_context[1] (error behavior).

## A3. MCP, retrieval, rerank, vector DB

**MCP** (`model/attributes/mcp/`, 56 files). Current (stable) keys:
- Identity and session: `mcp.method.name`, `mcp.session.id`, `mcp.transport`, `mcp.protocol.version`, `mcp.client.{name,title,version}`, `mcp.server.{name,title,version}`, `mcp.auth.client.name`.
- Requests and resources: `mcp.request.argument.<key>` (auto-scrubbed), `mcp.request.argument.{name,uri}`, `mcp.resource.uri` (auto-scrubbed), `mcp.resource.protocol`.
- Progress, logging and lifecycle: `mcp.progress.*`, `mcp.logging.*`, `mcp.cancelled.*`, `mcp.lifecycle.phase`, `mcp.protocol.ready`.
- Prompt results: `mcp.prompt.result.*`.

Deprecated MCP keys:
- `mcp.tool.name` → `gen_ai.tool.name` (backfill).
- `mcp.prompt.name` → `gen_ai.prompt.name` (backfill).
- `mcp.request.id` → `jsonrpc.request.id` (backfill).
- `mcp.tool.result.content` → `gen_ai.tool.call.result` (backfill).
- `mcp.tool.result.is_error` → `error.type` (`_status: null`). Its reason: "OTel uses error.type set to 'tool_error' when isError is true. Cannot be automatically backfilled…" (`mcp__tool__result__is_error.json`).
- All the other `mcp.tool.result.*` keys (`_status: null`, legacy).

So a failed MCP tool should carry **`error.type = "tool_error"`**.

**Retrieval / vector DB / rerank:**
- No conventions. A grep for `retriev|vector|rerank|pinecone|qdrant|chroma|weaviate|pgvector|milvus` under `model/` finds only the deprecated `gen_ai.rerank` op and memory attributes. `db.system.name` has no vector-DB enum.
- The supported substitute is the **memory span**: op `gen_ai.memory.client`, with `gen_ai.operation.name` set to `search_memory` and so on.
- Memory span attributes: `gen_ai.memory.store.id` ("a collection, namespace, or vector index"), `gen_ai.memory.record.id`, `gen_ai.memory.record.count`, `gen_ai.memory.query.text` (opt-in), `gen_ai.memory.records` (opt-in, MemoryRecord `{content,id,metadata,score}`).
- `gen_ai.embeddings.input` exists for embeddings spans.

## A4. Token summing / double counting

- Every usage key's `additional_context` says: "This attribute appears on both agent parent spans (aggregated totals) and LLM child spans (per-call values). When using sum() to count tokens, filter to `gen_ai.operation.type:ai_client` to avoid double-counting hierarchical spans."
  - Seen at `gen_ai__usage__input_tokens.json:11`, `gen_ai__usage__output_tokens.json:11`, `gen_ai__usage__total_tokens.json:5`, plus the cache keys.
- Subset rules:
  - `cache_read.input_tokens` ⊂ `input_tokens` (`gen_ai__usage__input_tokens.json:12`, `gen_ai__usage__cache_read__input_tokens.json:6`).
  - `reasoning.output_tokens` ⊂ `output_tokens` (`gen_ai__usage__output_tokens.json:12`).
  - `total_tokens = input + output` (`gen_ai__usage__total_tokens.json:6`).
- Docs, from the "Token Usage and Cost Gotchas" section of the manual instrumentation page:
  - If cached tokens are larger than input tokens, Sentry computes a negative cost.
  - `input_tokens` includes both cache-read and cache-write tokens.
- Assertions this supports:
  - Sum of `ai_client`-span tokens == `invoke_agent` tokens, when the agent span carries usage at all. That span's usage is optional.
  - For each span: cache_read ≤ input, reasoning ≤ output, total == input + output.
  - The product never sums usage across `invoke_agent` + `chat`.

## A5. What Sentry docs say the product needs

Main page: https://docs.sentry.io/platforms/javascript/guides/node/agent-tracing/manual-instrumentation/ (last_updated 2026-11-04). The old `…/tracing/instrumentation/ai-agents-module/` path now redirects to https://docs.sentry.io/platforms/javascript/guides/node/agent-tracing/.

- **Hierarchy** ("Span Hierarchy" section):
  - `invoke_agent` is the parent of one `gen_ai.chat` per model request and one `gen_ai.execute_tool` per tool run.
  - Model and tool spans are **siblings**. End the chat span before running the tool.
  - A standalone `gen_ai.chat` with no agent parent is valid.
- **Common** ("Common Attributes" section):
  - Set at span start: `gen_ai.operation.name` (required), `gen_ai.provider.name`, `gen_ai.request.model`, and `gen_ai.agent.name` / `gen_ai.tool.name` when applicable.
  - On failure: span status ERROR + `error.type` (low-cardinality).
  - Complex values must be JSON strings.
  - Conversation ID: reuse it across turns and traces. If there is none, **omit it** rather than deriving one from a trace or request ID.
- **AI request span**:
  - op `gen_ai.{operation.name}`; name `{op name} {request.model}`.
  - `operation.name` ∈ chat | embeddings | generate_content | text_completion.
  - MUST: `provider.name`, `request.model`, `response.model`.
  - SHOULD: `agent.name` (if under an agent), `pipeline.name` (if relevant).
  - Optional: input/output messages, `tool.definitions`, `system_instructions`, request params, `finish_reasons`, `response.id`, streaming metrics, usage.
  - Keep the system prompt in `gen_ai.system_instructions`. Conversation titles come from the first `role:"user"` message.
- **Invoke agent span**: op `gen_ai.invoke_agent`; name `invoke_agent {agent.name}`; `operation.name` MUST be `invoke_agent`; `agent.name` SHOULD be set. Optional: messages, `tool.definitions`, `system_instructions`, `pipeline.name`, usage.
- **Execute tool span**: op `gen_ai.execute_tool`; name `execute_tool {tool.name}`; `operation.name` MUST be `execute_tool`; `tool.name` and `agent.name` SHOULD be set. Optional: `tool.call.arguments`, `tool.call.result`, `tool.description`.
  - On failure: status ERROR + `error.type`. "Marking failed tools with an error status populates the Tool Errors widget."
- **Decision / Extraction / Memory spans**: ops `gen_ai.decide`, `gen_ai.extract`, `gen_ai.memory.client`; see the same page.
- **Handoff span**:
  - **Not in the current Node page**, which matches the deprecated op.
  - Older per-framework pages still show it, e.g. https://docs.sentry.io/platforms/javascript/guides/express/tracing/instrumentation/ai-agents-module/: op `gen_ai.handoff`, name `handoff from {from} to {to}`, followed by an `invoke_agent` for the target agent.
  - Recommendation: do not *require* handoff spans in contracts. At most allow them.
- **Conversations** (https://docs.sentry.io/product/agents/conversations/):
  - Grouping is by `gen_ai.conversation.id` alone. A conversation can span many traces, and one trace can hold several conversations.
  - The Errors count is "spans that ended with an error".
  - The Transcript needs `gen_ai.input.messages` with a user role.
- **Conversation ID on errors and logs**: the Node guide (https://docs.sentry.io/platforms/javascript/guides/node/agent-tracing/#tracking-conversations) says the ID "is applied to AI-related spans on the current isolation scope". **No doc found says errors or logs carry `gen_ai.conversation.id`.** Asserting that would test our examples' own correlation, not a product requirement. It needs an explicit choice, such as also setting it as a tag or log attribute.
- **Streaming**: since SDK 10.61.0, gen_ai spans are sent as standalone envelope items. These are required for Conversations, so a collector must parse span items, not just transactions.
- **Per-platform equivalents**: Python is https://docs.sentry.io/platforms/python/agent-tracing/manual-instrumentation/ and Laravel is https://docs.sentry.io/platforms/php/guides/laravel/agent-tracing/ (both linked from the Conversations page).

## B. telemetry-contracts

**What it does today:** a Bun + TypeScript CLI that compares Sentry's `gen_ai.*` attribute files with the upstream OTel GenAI registry and reports drift (`README.md:1-21`).
- Drift kinds reported: OTel-only keys, Sentry keys claiming `is_in_otel` but missing upstream, type mismatches, and deprecated keys.
- It also diffs a checked-in OTel baseline (`specs/otel-gen-ai-baseline.json`) against a live snapshot.
- It is "intentionally convention-only… does not inspect SDK source code, run provider packages, or validate product UI queries" (`README.md:31`).

**Inputs:**
- Sentry `model/attributes/gen_ai/*.json`, fetched from GitHub or read locally with `--source-root` (`src/domains/gen-ai/sentry-conventions.ts:41-60, 85-92`).
- OTel `registry.yaml`, parsed with a hand-rolled YAML block splitter (`src/domains/gen-ai/otel-manifest.ts:4-5, 25-110`).
- **No spans, no envelopes.**

**Runtime:** Bun 1.2.20, TypeScript 6, ESM. No runtime dependencies, only `@types/bun`, `@types/node` and `typescript` (`package.json`). Binary: `sentry-telemetry-contract` (`bin/telemetry-contracts.ts`).

**Spec format:** a normalized `SpecManifest` JSON with `{domain, attributes: {key: {type, brief, aliases, isInOtel, pii, deprecated}}, enums, source}` (`src/core/types.ts:10-32`). Reviewed equivalences live in TypeScript (`src/domains/gen-ai/convention-mappings.ts:8-29`). There is no declarative per-agent contract format.

**CI:** `.github/workflows/verify.yml`.
- On every PR and push: `bun run verify` (typecheck + `bun test` + deterministic demo), then upload `.artifacts/`.
- Weekly cron and manual runs: `bun run verify:live`, which posts the Markdown report to the job summary.

**Defects found (verified):**
1. The Sentry loader still reads `pii.key` (`src/domains/gen-ai/sentry-conventions.ts:21, 74`), but conventions renamed it to `apply_scrubbing` in [#426](https://github.com/getsentry/sentry-conventions/pull/426). Running `snapshot-sentry-conventions --source-root ../sentry-conventions` gave 76 attributes, **0 with a scrubbing value**.
2. `source.sha` is recorded as `"main"` even for a local checkout.
3. `GEN_AI_KNOWN_MAPPINGS` says Sentry keeps `gen_ai.usage.input_tokens.cached` / `.cache_write` / `output_tokens.reasoning`. Current conventions **deprecate** those in favor of the OTel names, so the mapping is stale.
4. It loads only `gen_ai/`. It does not load `mcp.*`, `error.type`, or the op and name files (`model/op`, `model/name`).

**History worth knowing:** commit `0222bd6` ("Trim telemetry contracts to convention drift scanner", 2026-05-11) deleted 2,286 lines of runtime contract code. That code is still readable at `08e001a`:
- `src/core/types.ts`: `NormalizedSpan {name, op, attributes, spanId, parentSpanId, traceId, status, source}`, `SpanMatch` (opStartsWith / attribute equals / oneOf / hasAttribute), `ContractRequirement {id, match, required[]}`, `Finding` with severities, and `expectedFindings` with expiry dates (known-failure allowlist).
- `src/core/evaluate.ts`: span matcher and rules `unknown-attribute`, `deprecated-emitted`, `replacement-missing`, type check, requirement check.
- `src/core/normalize.ts`: merges `data` + `attributes` and reads `sentry.op`.
- `src/domains/gen-ai/rules.ts`: required keys per span kind, e.g. invoke_agent needs `agent.name`, chat needs `request.model`, execute_tool needs `tool.name`.
- `src/suites/sentry-agent-monitoring/runner.ts:283-312`: runs `sh -lc <command>` per target and expects **stdout to be a JSON array of span-like objects**. No envelope parsing.
- `contract.ts`: "product surfaces", i.e. attributes the product reads, plus a source scanner over `../sentry`.

Stale run outputs from that era are still in the untracked `.artifacts/sentry-agent-monitoring*/`.

The README points runtime coverage to [getsentry/testing-ai-sdk-integrations](https://github.com/getsentry/testing-ai-sdk-integrations) (`README.md:117`). I did not find a local clone under `~/src`.

### Could it be the base for the new tool?

The new tool would (a) receive envelopes from JS, Python, PHP, Go and Rust SDKs run locally, and (b) assert a trace contract per agent type. Fit is **partial**: reuse the ideas and a few modules, and write the core new.

| Need | Reuse | New |
|---|---|---|
| Know valid keys, types, deprecations | `loadSentryGenAiConventions` + `SpecManifest` (after fixing `apply_scrubbing`, and extending to `mcp/`, `error.type`, `model/op`, `model/name`) | — |
| Receive envelopes from any SDK | nothing | Local HTTP ingest (`POST /api/<id>/envelope/`, gzip/br, newline-delimited envelope items: `transaction`, standalone `span` items from 10.61+, `event`, `log`); DSN pointing at localhost; or parse Spotlight's stream |
| Normalize spans across SDKs | `normalizeSpan` idea (merge `data`/`attributes`, read `sentry.op`) | Mapping transaction `spans[]` + root `contexts.trace`; span v2 items with typed attributes `{value,type}`; status mapping (`internal_error`/`error`/code 2); per-SDK quirks |
| Per-span required attributes | `SpanMatch` + `ContractRequirement` + `evaluateContract` (`08e001a`) | Requirements per agent type (e.g. "tool-calling agent", "multi-agent", "MCP server", "RAG via memory") |
| Expected span tree shape | — | Parent/child tree builder and matcher, e.g. `invoke_agent > (chat, execute_tool, chat)`, siblings not nested, counts/order |
| Error status on failed tools | — | Assert `status=error` + `error.type` on `execute_tool` (and `tool_error` for MCP) |
| No token double counting | — | Cross-span arithmetic: Σ `ai_client` usage vs `invoke_agent`; per span cache_read ≤ input, reasoning ≤ output, total = in + out |
| Errors and logs carry conversation id | — | Join `event`/`log` items to spans by trace_id; assert the chosen key (decide the key first; docs do not define it) |
| Deprecated-key warnings | `deprecated-emitted`/`replacement-missing` rules | — |
| Known-failure allowlist | `expectedFindings` with `expiresAt` | — |
| Reports + CI | Markdown/JSON report writers, `.artifacts` upload pattern | Per-SDK matrix job that boots the example, points DSN at the collector, runs scenario, evaluates |
| OTel drift context | whole current repo | — |

Recommendation:
- Keep telemetry-contracts as the convention-drift scanner it now is. Its README says runtime checks "should live outside this repository" (`README.md:144`).
- Build the envelope collector and trace-contract evaluator as a new package. Copy, or depend on, `SpecManifest`/`loadSentryGenAiConventions` from it, and port the deleted `evaluate.ts`, `SpanMatch` and `expectedFindings` design from `08e001a`.
- The new work is the collector, the cross-SDK normalizer, the tree and cross-span assertions, and the error/log correlation. That is most of the value.
