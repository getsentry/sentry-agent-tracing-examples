# sentry-python AI tracing: claim check

**What I read:** `origin/master` at `20004c628238563206c0ae36fb0114bec57999b0` (2026-12-04T09:30:49Z), in `~/src/sentry-python`. All paths below are `origin/master:<path>:<line>` unless marked `2.x`.

**Releases:**
- Latest stable: **3.0.2**, tagged 2026-11-30 (`CHANGELOG.md:3`, `sentry_sdk/consts.py:2068`). 3.0.0 is the new major (`CHANGELOG.md:33-44`).
- 3.1.0b3 is a prerelease from 2026-12-03. It is not on master.
- The 2.x line is still maintained on branch `origin/2.x`. Its latest release is **2.77.0** (2026-11-25).

**Headline:** many of the claims describe **2.x behavior**. In 3.0:
- `send_default_pii` and `include_prompts` were removed and replaced by `data_collection`.
- `ai_track` was removed.
- Span streaming is now the only tracing mode.

See `MIGRATION_GUIDE.md:1-300`. Pick one major for the examples. On 3.x, most of the claims below change.

---

## 1. Auto-enabled AI integrations — VERIFIED (with notes)
- `_AUTO_ENABLING_INTEGRATIONS` is at `sentry_sdk/integrations/__init__.py:72-111`. It includes anthropic (74), boto3 (78), cohere (83), google_genai (89), huggingface_hub (94), langchain (95), langgraph (96), mcp (98), openai (99), openai_agents (100) and pydantic_ai (101).
- litellm, mistral and typesafe are **not** in the list, so they are opt-in. The modules exist: `sentry_sdk/integrations/{litellm,mistral,typesafe}.py`.
- Bedrock goes through the boto3 integration: `sentry_sdk/integrations/boto3/_services/bedrock.py:610,623` emits op `gen_ai.chat` with operation `chat`.
- MCP covers the server side only (see item 6).
- **LangGraph agent name:** `_get_graph_name` returns the first string from the compiled graph's `name`, `graph_name`, `__name__` or `_name` (`langgraph.py:52-58`). It then sets `gen_ai.agent.name` and `gen_ai.pipeline.name` (`langgraph.py:120-133`). Without `compile(name=...)` you get whatever default `name` LangGraph's `Pregel` carries. I did not confirm that default from the langgraph package.
- **New in 3.0:** turning on an agent integration (LangChain, OpenAI Agents or Pydantic AI) no longer disables openai, anthropic and google_genai. Those integrations now skip their own chat span when they are inside a framework chat span (`MIGRATION_GUIDE.md:53`).
- Minimum versions: openai_agents 0.10.3, mcp 2.0, langgraph 0.6.6, pydantic_ai 1.76.0 and google_genai 1.29.0 (`integrations/__init__.py:122-185`).
- **Not present** anywhere under `sentry_sdk/`: claude_agent_sdk, crewai, autogen, strands, smolagents, agno, llama_index, google ADK, dspy, instructor. A case-insensitive grep found only one hit, the word "provider-agnostic" in `langchain.py:894`.

## 2. openai_agents handoff spans — VERIFIED, but only in 3.x
- Removed by commit `b2d5572ad` "ref(openai-agents): Remove handoff spans (#7564)" (getsentry/sentry-python#7564), dated 2026-09-23. It first shipped in **3.0.0b1 / 3.0.0**.
- `MIGRATION_GUIDE.md:107`: there is no workflow span and no `handoff from X to Y` span any more. Agents that hand off to each other appear as **sibling `invoke_agent` spans**.
- On **2.x the handoff spans still exist**: `2.x:sentry_sdk/integrations/openai_agents/spans/handoff.py`.
- `OP.GEN_AI_HANDOFF` still exists (`consts.py:1519`) but nothing uses it.
- The docstring at `patches/agent_run.py:206-207` still says "creates and manages handoff spans". It is stale: the code at lines 200-235 only ends the invoke_agent span.

Spans on master:

| Span | op | Name | `gen_ai.agent.name` |
|---|---|---|---|
| invoke_agent | `gen_ai.invoke_agent` | `invoke_agent {agent.name}` | yes, `spans/invoke_agent.py:72` (span at 25-31) |
| chat | `gen_ai.chat` | `chat {model}` | yes, `spans/ai_client.py:220` (span at 210-219) |
| execute_tool | `gen_ai.execute_tool` | `execute_tool {tool.name}` | yes, set at end, `spans/execute_tool.py:38` (span at 18-27) |

- execute_tool spans are created only for `FunctionTool` (`patches/runner.py:49`).
- invoke_agent spans no longer carry model, request parameters, tools or token usage. That data is on the child chat spans (`MIGRATION_GUIDE.md:109`).

## 3. `sentry_sdk.ai.set_conversation_id` — VERIFIED, with corrections
- Signature: `set_conversation_id(conversation_id: str) -> None` (`ai/utils.py:489-494`), exported at `ai/__init__.py:6`.
- It stores the value on the **current scope** as `Scope._gen_ai_conversation_id` (`scope.py:819-825`). There are also `get_conversation_id` and `remove_conversation_id` (827-837). It is copied when a scope is forked (280) and merged on update (1629-1630).
- **Applied when:** at span end (`traces.py:329-338`), it sets `gen_ai.conversation.id` on a span only if the span has `gen_ai.operation.name` or a `sentry.op` starting with `ai.` or `gen_ai.`. It reads the scope the span was started on.
  - It is therefore applied to child gen_ai spans automatically.
  - It is **not** applied to non-AI spans, **not to logs, and not to errors**. Nothing in `apply_to_event` or `apply_to_telemetry` reads it; the only reader is `traces.py:330`.
- Workaround for logs and all spans: `sentry_sdk.set_attribute("gen_ai.conversation.id", ...)`. Scope attributes are copied onto logs, metrics and spans if not already set (`scope.py:1416-1427, 1580-1603, 1692-1699`). They are not copied onto error events.
- Origin: commit `3bbd0e436` (getsentry/sentry-python#5362); streaming support in `d3ca0b1c0` (getsentry/sentry-python#6866).

Other places a conversation id comes from:
- **OpenAI Responses API:** `conversation=` (a string, or a dict with `id`) becomes `gen_ai.conversation.id` (`integrations/openai.py:377-385`).
- **openai_agents:** `Runner.run(..., conversation_id=...)` and `run_streamed(...)`. The id is stored on the cloned agent (`patches/runner.py:146-149, 223-226`) and set on the invoke_agent, chat and execute_tool spans (`invoke_agent.py:87-89`, `ai_client.py:289-293`, `execute_tool.py:48-51`).
- Nothing reads an openai_agents `session` id.
- **langgraph `thread_id`: NOT FOUND.** Under `sentry_sdk/`, `thread_id` appears only in the profiler and `traces.py:458`.

## 4. Agent name on raw-client calls; `ai_track` — CORRECTED
- There is no API to set an agent name for raw client calls. `GEN_AI_AGENT_NAME` is set only by langchain (`langchain.py:478,720`), langgraph, openai_agents and pydantic_ai (`pydantic_ai/utils.py:26`).
- Workarounds:
  - `sentry_sdk.set_attribute("gen_ai.agent.name", ...)` on the scope. It applies to every span and log in that scope, AI or not (see item 3).
  - Or start your own span with `sentry_sdk.start_span(name, attributes, parent_span, active, links)` (`traces.py:132-138`) or `@sentry_sdk.trace(name=, attributes=, active=)` (`traces.py:772-777`), passing `{"sentry.op": "gen_ai.invoke_agent", "gen_ai.operation.name": "invoke_agent", "gen_ai.agent.name": ...}`.
- **`@ai_track` was removed in 3.0** by commit `aa010c617` (getsentry/sentry-python#7061). `sentry_sdk.ai.monitoring`, `record_token_usage` and `set_ai_pipeline_name` were removed too (`MIGRATION_GUIDE.md:244-246`). The file does not exist on master.
- On **2.x** `ai_track` is deprecated (getsentry/sentry-python#7005). Its op is `ai.pipeline` for the outermost call and `ai.run` when nested (`2.x:sentry_sdk/ai/monitoring.py:32-45`). It does **not** create a `gen_ai.invoke_agent` span.

## 5. Hand-rolled tool loop on raw openai/anthropic — VERIFIED
- You get only `gen_ai.chat` spans, from `openai.py:733-741` and `anthropic.py:802,903,1158,1262`. Embeddings produce `gen_ai.embeddings`.
- There is **no public execute_tool helper**. The only public helpers in `sentry_sdk/ai/utils.py` are message normalization, `set_data_normalized` and `set_conversation_id`.
- Integrations that do create execute_tool spans: openai_agents, pydantic_ai (`pydantic_ai/spans/execute_tool.py:35`), langchain (`langchain.py:710`) and google_genai automatic function calling (`google_genai/utils.py:679-690`, a private `_create_tool_span`). The google_genai span does not set `gen_ai.operation.name`.
- To get tool spans yourself, call `sentry_sdk.start_span(name=f"execute_tool {name}", attributes={"sentry.op": "gen_ai.execute_tool", "gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": name})`.

## 6. MCP client side — VERIFIED: not traced
- `MCPIntegration.setup_once` patches only `_patch_lowlevel_server` and `_patch_handle_request` (`mcp.py:55-62`). The imports are server-only (`mcp.server.lowlevel`, `mcp.server.streamable_http`; `mcp.py:26-45`).
- Spans use op `mcp.server` (`consts.py:1585`) with names like `tools/call {name}` and `resources/read {uri}` (`mcp.py:213-218, 388-393`).
- The standalone `fastmcp` package no longer has its own instrumentation (`MIGRATION_GUIDE.md:216`).

## 7. Content capture — CORRECTED for 3.x
- **3.x:** `send_default_pii` and every integration's `include_prompts` were **removed** (`MIGRATION_GUIDE.md:240, 275`). Grepping `sentry_sdk/` finds no hits for either name.
- The control is now the top-level option `data_collection` (`consts.py:1608`, `sentry_sdk/data_collection.py`):
  - `data_collection={"gen_ai": {"inputs": bool, "outputs": bool}}`. **Both default to `True`** (`data_collection.py:223-227`), so prompts and responses are captured by default.
  - MCP has its own setting, `data_collection={"mcp": {"inputs": ..., "outputs": ...}}`, also defaulting to `True` (`data_collection.py:230-234`; `MIGRATION_GUIDE.md:54`).
- Semantics: integrations check `client.options["data_collection"]["gen_ai"]["inputs"]` or `["outputs"]` directly, for example `openai.py:394,626` and `openai_agents/spans/ai_client.py:260`.
  - inputs covers request messages, system instructions, tool definitions and tool-call arguments.
  - outputs covers response text, tool calls and tool results.
- 3.x no longer truncates messages or replaces binary content with `[Filtered]` (`MIGRATION_GUIDE.md:269`).
- To match the old `send_default_pii=False`, use the config at `MIGRATION_GUIDE.md:309-345`.
- **No environment variable** controls this. The only `SENTRY_*` variables read are AGENT_HINTS, BAGGAGE, DEBUG, DSN, ENVIRONMENT, KEEP_ALIVE, RELEASE, SPOTLIGHT, TRACE and USE_ENVIRONMENT.
- **2.x:** content is captured only with `send_default_pii=True` **and** `include_prompts=True` (the default). See `2.x:integrations/openai.py:125,434`. `data_collection` exists there as an option that overrides `send_default_pii` when set (`2.x:consts.py:1552-1564`).

## 8. Span ops — CORRECTED
Ops actually emitted on master (`OP.*` used in `sentry_sdk/integrations/`):

| op | Emitted by |
|---|---|
| `gen_ai.chat` | 21 sites: openai, anthropic, cohere, google_genai, mistral, litellm, bedrock, huggingface, langchain, openai_agents, pydantic_ai |
| `gen_ai.embeddings` | 6 sites |
| `gen_ai.invoke_agent` | 6 sites |
| `gen_ai.execute_tool` | 4 sites, plus langchain |
| `gen_ai.text_completion` | huggingface, langchain |
| `gen_ai.decide` | typesafe, `typesafe.py:244,330`. Was `gen_ai.evaluate` in 2.x (`MIGRATION_GUIDE.md:77`) |
| `mcp.server` | mcp |

- Defined but unused: `gen_ai.handoff`, `gen_ai.create_agent` (the langgraph create_agent span was removed, `MIGRATION_GUIDE.md:108`), `gen_ai.evaluate`, `gen_ai.responses` (OpenAI Responses now emits `gen_ai.chat` with operation `chat`, `MIGRATION_GUIDE.md:75,103`), and the old `ai.*` cohere and anthropic ops (`consts.py:1497-1521`).
- **`gen_ai.rerank`: NOT FOUND.** No extract, classify or structured-output op exists either. `decide` is the only one of that kind.
- Attribute renames in 3.0 (`MIGRATION_GUIDE.md:86-101`): `gen_ai.system` becomes `gen_ai.provider.name`; `gen_ai.tool.input` / `gen_ai.tool.output` become `gen_ai.tool.call.arguments` / `gen_ai.tool.call.result`; the cache and reasoning token keys are renamed.

## 9. Span streaming — CORRECTED: it is the only mode in 3.x
- `trace_lifecycle` is still accepted, but any value other than `"stream"` is ignored with a warning (`client.py:353-355`; `consts.py:1936-1938`; `MIGRATION_GUIDE.md:270`).
- `stream_gen_ai_spans` was removed (`MIGRATION_GUIDE.md:269`). Transactions and `sentry_sdk.tracing` were removed by commit `ddf54ef8b` (getsentry/sentry-python#7468).
- Envelope item: type `span`, content type `application/vnd.sentry.items.span.v2+json` (`_span_batcher.py:37-38`). Batches flush at up to 1000 spans or 5 MB, every 5 seconds, or when a segment span ends (`_span_batcher.py:30-35, 141`).
- **2.x:** `trace_lifecycle: "static" | "stream"` is opt-in (`2.x:consts.py:1417, 1903-1904`).

## 10. Test infrastructure and Spotlight — VERIFIED
Fixtures in `tests/conftest.py`:
- `sentry_init` (339-385) uses a no-op `TestTransport` and installs a flush handshake so the span batcher drains before assertions (280-336).
- `capture_events` (387-404) keeps `type == "event"` items only.
- `capture_envelopes` (407-428) keeps raw envelopes.
- **`capture_items(*types)`** (431-468) unpacks the `span`, `log` and `trace_metric` batch items and flattens attribute `{value}` objects. This is the one to use for spans in 3.x.
- There is also `capture_items_forksafe` (488).

Spotlight (`sentry_sdk/spotlight.py`):
- Enabled by the `spotlight: bool | str` option (`consts.py:1643`) or the `SENTRY_SPOTLIGHT` env var. The precedence rules are at `spotlight.py:87-147`.
- Default URL: `http://localhost:8969/stream` (`spotlight.py:24`).
- It POSTs each serialized envelope with `Content-Type: application/x-sentry-envelope` (`spotlight.py:48-66`). After a failure it backs off exponentially, up to 60 s, and drops envelopes while backing off.
- It receives the **same envelopes as the transport**:
  - events, via `client.py:767-768`;
  - span, log and metric batches and sessions, via `_capture_envelope` at `client.py:330-334`.
  - These envelopes are sent after the `before_send*` hooks run.
- **With no DSN**, Spotlight forces `error_sampler` and `traces_sampler` to 1.0 (`client.py:370-373`). With a DSN set, sampling is unchanged.
- It works as a local ingest stand-in. Your checker must parse span v2 items (the `items[]` with `attributes: {k: {value, type}}`).

## 11. Token double-counting guards — VERIFIED (3.x)
- **invoke_agent spans carry no token usage.** Usage is set only on chat spans (`MIGRATION_GUIDE.md:109`). In code, no `GEN_AI_USAGE*` attribute is set in `openai_agents/spans/invoke_agent.py`, `pydantic_ai/spans/invoke_agent.py` or `langgraph.py`. langchain sets usage only in `on_chat_model_end` / `on_llm_end` (`langchain.py:605,664`).
- **No duplicate chat spans** when a framework calls a provider SDK:
  - Agent frameworks open chat spans through `_AgentFrameworkChatGenerationContext`, which sets the scope flag `_agent_framework_chat_generation_entered` (`traces.py:84-129`).
  - The openai, anthropic and google_genai wrappers return early when the flag is set (`openai.py:715,793,1313,1381`; `anthropic.py:786,887,1108,1210`; `google_genai/__init__.py:75,139,199,242`).
  - So an openai_agents chat span and an OpenAI-client chat span are not both emitted.
- Not guarded: a manual `gen_ai.invoke_agent` span you create yourself around raw-client calls. The SDK never adds usage to it, so nothing doubles unless you set usage on it.
