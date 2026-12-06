# Privacy configuration for AI agent tracing — what exists, what is real, where to show it

Research date: 2026-12-05. VERIFIED = I read the code or primary doc. REPORTED = secondary source or a research sub-agent's summary that I did not re-read.

## Answer first

- **Every Sentry SDK records prompts and responses by default** (JS v11, Python 3.x, PHP 5 beta). The one exception is Laravel 4.x, which still follows `send_default_pii=false` until `data_collection` is set.
- **Only JS can decide per call.** Since 11.15.0 (2026-11-19), `recordInputs`/`recordOutputs` can be functions that run in the caller's async context, so they can decide per tenant or per user. Python 3.x removed the per-integration `include_prompts` switch, so per-request decisions need `before_send_span` code there. PHP 4.x has only `before_send_transaction`.
- **Server-side scrubbing does touch prompts.** Since Relay 26.11.0 (2026-11-15), "Use Default Scrubbers" replaces emails, card numbers, IBANs, US SSNs and bearer tokens inside `gen_ai.*` content, and JWTs since 2026-11-30 (not yet deployed or documented). Custom rules apply only when the rule names the attribute exactly.
- **eve plus Sentry has a surprise.** `Sentry.eveInstrumentation()` returns a trace policy that always records content, which overrides eve's own rule of metadata only for Slack DMs and private channels. To keep the audience rule you must override `tracePolicy`.
- **Recommendation: six patterns** (Part 3): metadata-only in prod, per-tenant ZDR opt-out, Slack audience, regex PII redaction, MCP secrets, and dropping or pseudonymising opted-out users. A seventh, tool-result redaction for RAG, is optional.

---

## Part 1 — Controls per SDK

### JavaScript (`getsentry/sentry-javascript` origin/develop `82e7035d85`, 2026-12-05; latest release 11.23.0, 2026-12-02)

**`dataCollection`** — VERIFIED `packages/core/src/types/datacollection.ts`, defaults in `packages/core/src/utils/data-collection/resolveDataCollectionOptions.ts:8-21`:

| key | default | notes |
|---|---|---|
| `userInfo` | `true` | auto `user.*`, IP; also strips `client.address`/`mcp.resource.uri` from MCP spans when false (`integrations/mcp-server/piiFiltering.ts`) |
| `cookies`, `urlQueryParams` | `true` | `boolean \| {allow:[]} \| {deny:[]}`. A built-in sensitive-key filter always runs, but only on key-value data (headers, cookies, query) |
| `httpHeaders` | `{request:true,response:true}` | |
| `httpBodies` | all 4 targets | `[]` disables |
| `graphQL` | `{document:true,variables:true}` | |
| `genAI` | `{inputs:true,outputs:true}` | integration options win over it |
| `mcp` | `{inputs:true,outputs:true}` | falls back to `genAI` when unset (`mcp-server/transport.ts:52`); added 11.9.0 (2026-10-23) |
| `databaseQueryData`, `queues` | `true` | |
| `stackFrameVariables` | `true` | |
| `frameContextLines` | `5` | |

- `sendDefaultPii` was **removed in 11.0.0** (2026-09-23, [#22918](https://github.com/getsentry/sentry-javascript/pull/22918)), after being deprecated in 10.57.0. VERIFIED from the CHANGELOG.
- **Per-integration options and per-call functions.** VERIFIED in `packages/server-utils/src/ai/core/utils.ts:44,112`:
  ```ts
  type GenAiRecordingOption<TCall> = boolean | ((call: TCall) => boolean | undefined);
  ```
  - The function "runs once when the call starts, in the caller's async context, so it can read request-scoped state". It can read AsyncLocalStorage, the isolation scope, or request headers, so a per-tenant, per-user or per-channel decision works.
  - Returning `undefined` falls back to `dataCollection.genAI`. If the function throws, nothing is recorded.
  - Precedence: integration option, then `dataCollection.genAI`, then `true`.
  - Released for OpenAI in [#26464](https://github.com/getsentry/sentry-javascript/pull/26464), and for Anthropic, Google GenAI, Mistral, LangChain, LangGraph, Mastra, Workers AI, Bedrock, pi-ai, Flue, pi-durable and Vercel AI in [#26468](https://github.com/getsentry/sentry-javascript/pull/26468) to [#26473](https://github.com/getsentry/sentry-javascript/pull/26473), all in **11.15.0 (2026-11-19)**. TanStack AI followed in 11.21.0.
  - What the function receives, by integration:
    - OpenAI: `{operation, request}` (`ai/openai/types.ts`).
    - Anthropic: `{operation:'chat', request}` or `{operation:'execute_tool', tool:{name}, input}` (`ai/anthropic-ai/types.ts`).
    - Vercel AI: `{type, event}`, where `type` is for example `generateText`, `languageModelCall` or `executeTool` (`vercel-ai-dc-subscriber.ts`).
  - The same `call` object goes to the new `onSpanStart(span, call)` and `onSpanEnd(span, call, {response, error})` hooks (`ai/core/span-hooks.ts`, 11.15.0). These hooks can add attributes, such as a tenant id or redaction markers.
  - **MCP is the exception.** `wrapMcpServerWithSentry(server, {recordInputs, recordOutputs})` accepts booleans only (`mcp-server/types.ts:223`), so there is no per-call decision for MCP.
- **Vercel AI precedence** (VERIFIED, `vercel-ai-dc-subscriber.ts:1055-1105`):
  1. Integration-level `recordInputs`/`recordOutputs` (boolean, or a function result).
  2. The per-call AI SDK telemetry flag (`experimental_telemetry`/`telemetry.recordInputs`).
  3. `dataCollection.genAI`.
  - Under `eveIntegration()`, step 2 is skipped unless `ai` withheld the result. `ai` ≥ 7.0.163 strips the content itself when the flag is false.
- **`beforeSendSpan`** receives a `StreamedSpanJSON` (`{name, attributes, ...}`) and must return one, so it **cannot drop spans** (`types/options.ts:599,644`).
  - `traceLifecycle:'stream'` is the v11 default. `beforeSendTransaction` and `ignoreTransactions` are ignored unless `traceLifecycle:'static'`, and are deprecated for v12.
  - Use `ignoreSpans: (string|RegExp|{name?,op?,attributes?})[]` to drop spans.
  - Use `tracesSampler` to drop whole traces, for example for opted-out users.
  - `beforeSend` and `beforeSendLog` cover errors and logs. Prompts also leak into errors, through exception messages, and into logs.
- **Truncation was removed.** `enableTruncation` and all AI truncation were dropped in [#23045](https://github.com/getsentry/sentry-javascript/pull/23045) (2026-08-06, v11 breaking change). VERIFIED.
- **No built-in PII redaction of message content** in the SDK. The sensitive-key filter applies only to headers, cookies and query strings, never inside `gen_ai.input.messages`. VERIFIED by grep of `server-utils/src/ai`.
- **eve** (`vercel/eve` origin/main 2026-12-04, eve 1.9.0, released 2026-12-04). VERIFIED.
  - **eve's own rule:** each channel sets an audience of `public`, `private` or `unknown`. In Slack, a public channel is `public`; DMs, group DMs and private channels are `private`; a failed lookup counts as `private` (`docs/channels/slack/reference.mdx:67`).
  - The default policy records content only in development, or for `public` audiences in preview and production (`docs/observability/instrumentation.mdx`, table under "Control inputs and outputs").
  - `tracePolicy` receives `{agentName, channel, audience, environment, principalType}`.
  - "Every AI SDK telemetry integration in the process receives the same model call content", and content is sent when **any** file's `tracePolicy` allows it.
  - **Sentry's side** (`packages/server-utils/src/eve.ts:85`, `packages/node/src/eve.ts`): `eveTracePolicy()` always returns `{emit:true, recordInputs:true, recordOutputs:true}`, and Sentry then filters only by the global `dataCollection.genAI`.
  - **Result:** with the documented one-liner `defineInstrumentation(Sentry.eveInstrumentation({dsn}))`, **Slack DM content is recorded in production**, and every other AI SDK telemetry consumer in the process receives it too.
  - **Fix in user code:** `defineInstrumentation({ ...Sentry.eveInstrumentation({dsn}), tracePolicy: ({audience, environment}) => ({ emit: true, recordInputs: audience === 'public' || environment === 'development', recordOutputs: /* same */ }) })`. On eve ≥ 1.0.0-rc.10 with `ai` ≥ 7.0.163, `ai` then strips the content and Sentry honours it (`gen-ai-recording-mode.ts`). I read this path in the code but did not run it.
  - **Gap (SDK):** Sentry's default should mirror eve's audience default, or at least document the override.

### Python (`getsentry/sentry-python` origin/master `20004c628`, 2026-12-04; latest 3.0.2, 2026-11-30; 3.0.0 was 2026-11-23)

- **`data_collection`** (VERIFIED, `sentry_sdk/data_collection.py:140-240`), with snake_case keys:
  - `user_info`, `cookies`, `http_headers`, `http_bodies`, `url_query_params` (`{"mode": "off"|"denylist"|"allowlist", "terms": [...]}`).
  - `graphql`, `gen_ai: {"inputs", "outputs"}` (default `True`/`True`), `mcp: {"inputs", "outputs"}` (default `True`/`True`).
  - `database_query_data`, `queues`, `stack_frame_variables`, `frame_context_lines`.
  - The built-in `_SENSITIVE_DENYLIST` (`:50`; auth, token, secret, password, key, jwt, bearer, session and similar) is applied only to key-value data.
- **Removed in 3.0** (VERIFIED, `MIGRATION_GUIDE.md`):
  - `send_default_pii` (`:240`).
  - `include_prompts` on every GenAI integration (`:275`).
  - `event_scrubber`/`EventScrubber`/`DEFAULT_DENYLIST` (`:258`). The guide says to use `before_send` for custom scrubbing.
  - `before_send_transaction` (`:253`).
  - `stream_gen_ai_spans` (`:269`). GenAI integrations "no longer truncate messages" and no longer replace base64 binary with `[Filtered]`.
  - MCP content moved from `gen_ai` to `data_collection["mcp"]` (`:54`).
- **Consequence:** Python 3.x has **no per-integration and no per-call content switch**. Integrations read the global option directly (`integrations/openai.py:394`, `anthropic.py:548`). Per-request decisions need custom code.
- **Hooks:**
  - `before_send_span(span: SpanJSON, hint)` can change `span["attributes"]` and `name` but **cannot drop** a span (`consts.py:2036`).
  - `ignore_spans: list[str | Pattern | {"name", "attributes"}]` drops spans (`_types.py:505-511`).
  - `traces_sampler` drops whole traces.
  - `before_send_log` and `before_send` cover logs and errors.
  - `sentry_sdk.set_attribute(k, v)` (`api.py:192`) puts request-scoped attributes on spans, which `before_send_span` can then key on.

### PHP / Laravel

- **sentry-php 4.39.0** (2026-12-01). VERIFIED via `gh api`.
  - `data_collection` was added in **4.33.0**. Any non-null value ignores `send_default_pii`.
  - Defaults include `gen_ai => ['inputs' => true, 'outputs' => true]` (`src/DataCollection/DataCollectionOptions.php:40-56`).
  - Only `before_send`, `before_send_transaction`, `before_send_log`, `before_send_metric`, `before_send_check_in`, `ignore_transactions` and `traces_sampler` exist. **There is no `before_send_span` and no `ignore_spans` in 4.x.**
  - sentry-php core has no AI integration of its own; plain PHP uses manual `gen_ai.*` spans.
  - **5.0.0-beta1** (2026-11-17) removes `send_default_pii`, and the `data_collection` defaults collect more.
- **sentry-laravel 4.31.0** (2026-11-19).
  - `laravel/ai` tracing has existed since 4.27.0; `data_collection` since **4.29.0** (2026-10-08).
  - **Gating:** `Features/Feature.php:138-147`. When `data_collection` is `null` (the default), content follows `send_default_pii` (default `false`), so **Laravel 4.x records no prompts out of the box**. When `data_collection` is set, the switch is `data_collection.gen_ai.inputs/outputs`.
  - **Truncation and binary still apply in Laravel:** `AiDataSanitizer::MAX_MESSAGE_BYTES = 20000`, a 10,000-character limit per message, and data URIs or base64 replaced with `[Blob substitute]` (`Features/Ai/AiDataSanitizer.php:11-23`).
  - **Per-request options:** custom `before_send_transaction` code that edits `$event->getSpans()[i]->getData()`, or `traces_sampler`.
  - Changing `getOptions()->getDataCollection()->setGenAi([...])` per request works under PHP-FPM, because the gate re-reads the option on every call. It is not documented and is unsafe under Octane.

### Go / Rust (OTLP to Sentry)

- **sentry-go v0.50.0** (2026-10-08; v1.0.0-alpha.1 2026-10-19). VERIFIED in `client.go`.
  - `DataCollection` has no GenAI field, and there are no Go AI integrations.
  - `BeforeSendTransaction`, `BeforeSendLog` and `BeforeSend` exist; there is no span hook.
  - Go agents trace through OTel, so content control lives in the instrumentation library or in an OTel `SpanProcessor` or Collector.
- **adk-go** (`internal/telemetry/logger.go:38,115-126,327`, commit 2026-12-04). VERIFIED.
  - It reads `OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT`.
  - **Only `SPAN_ONLY` or `SPAN_AND_EVENT` puts content on span attributes.** `true`/`1` maps to `EVENT_ONLY` (log records), which Sentry's span view does not show.
  - The default is no content.
- **rig** (v0.47.2, 2026-12-02). VERIFIED.
  - `AgentBuilder::record_content_telemetry(bool)` defaults to `false` (`crates/rig-agent/src/agent/builder.rs:302-307`).
  - It is set per agent, so a per-tenant decision is possible by building agents per tenant.
- **OTel spec.** The GenAI semconv moved to `OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT` = `NO_CONTENT` (default) / `SPAN_ONLY` / `EVENT_ONLY` / `SPAN_AND_EVENT`, in semantic-conventions-genai PR #543 (2026-10-26). The spec says content on attributes suits pre-production and recommends external storage plus a reference in production (PR #490, 2026-10-27). REPORTED by the sub-agent, which read [gen-ai-spans.md](https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/gen-ai-spans.md). The older Python contrib name, `..._CAPTURE_MESSAGE_CONTENT`, is still what adk-go reads.
- **Collector.** The `redaction` processor (`allowed_keys`, `allow_all_keys`, `ignored_keys`, `blocked_values` regex, `blocked_key_patterns`) and the `transform`/`attributes` processors (`hash`, `delete`, `replace_pattern`) are the filtering layer. VERIFIED in the [README](https://github.com/open-telemetry/opentelemetry-collector-contrib/tree/main/processor/redactionprocessor) (last commit 2026-12-03).

### Sentry server side (Relay origin/master `af86373`, 2026-12-04; sentry-conventions `f4237c59`, 2026-12-04)

- **What `apply_scrubbing: manual` means.** sentry-conventions marks `gen_ai.input.messages`, `gen_ai.tool.call.arguments` and the other content attributes as `manual` (`model/attributes/gen_ai/gen_ai__input__messages.json:5`). The schema says manual "requires manual scrubbing rules" (`schemas/attribute.schema.json:25`).
  - Relay maps `Manual` to `Pii::Maybe` (`relay-event-schema/src/protocol/attributes.rs:143`).
  - `Pii::Maybe` fields are **not** matched by `**` or by value-type selectors such as `$string` (`relay-pii/src/selector.rs:104-120`).
  - So a generic Advanced Data Scrubbing rule ("Mask credit cards on `$string`") **does not** reach prompts. VERIFIED.
- **Default scrubbers do reach prompts, as replace-only rules.**
  - With "Data Scrubber" and "Use Default Scrubbers" on, Relay applies `@email`, `@creditcard`, `@iban`, `@usssn`, `@bearer` and `@jwt` **replace** rules to `attributes.'gen_ai.input.messages'`, `gen_ai.output.messages`, `gen_ai.system_instructions`, `gen_ai.tool.call.arguments`, `gen_ai.tool.call.result`, `gen_ai.tool.definitions`, `gen_ai.tool.name`, the legacy `gen_ai.prompt`, `gen_ai.request.messages` and `gen_ai.response.text`, and the `mcp.*` result keys. The rest of the text is kept (`relay-pii/src/convert.rs:69-143`).
  - Shipped in Relay **26.11.0** (2026-11-15; [#6511](https://github.com/getsentry/relay/pull/6511), [#6612](https://github.com/getsentry/relay/pull/6612)).
  - JWT was added in [#6786](https://github.com/getsentry/relay/pull/6786) (2026-11-30, unreleased).
  - Card numbers must pass a Luhn check since [#6721](https://github.com/getsentry/relay/pull/6721) (2026-11-19).
  - Product doc [docs/product/agents/privacy.mdx](https://docs.sentry.io/product/agents/privacy/) (last changed 2026-11-03) lists email, card, IBAN, SSN and bearer, and **omits JWT and the `mcp.*` keys**. That is a docs gap.
- **Advanced rules work if they name the attribute.** A Relay test shows `{"applications": {"attributes.'gen_ai.tool.call.result'.value": ["@email:replace"]}}` scrubbing a streamed span (`relay-pii/src/eap.rs:216-250`). VERIFIED.
  - The Advanced Data Scrubbing UI has dataset choices `default`, `logs` and `metrics` only, with **no spans dataset** (`sentry static/app/views/settings/components/dataScrubbing/types.tsx:117-124`).
  - So span-attribute rules must be typed by hand as a source in the "default" dataset. That is undocumented. **Gap (product).**
- **OTLP spans get the same treatment.** OTLP spans are converted with `otel_to_sentry_span_v2` (`relay-server/src/processing/spans/integrations/otel.rs:28`) and go through the same `scrub_span` (`processing/spans/process.rs:463`). VERIFIED.
- **The checker cannot see server-side scrubbing.** It sees SDK envelopes before Relay. Server-side scrubbing can only be asserted by reading spans back through the Sentry API.

---

## Part 2 — Real-world patterns (2025 – Nov 2026)

Sub-agent evidence is REPORTED unless I re-read it. Pages marked "undated" were read on 2026-12-05.

| # | Pattern | How common | Evidence (dated) | Sentry mapping | Gap |
|---|---|---|---|---|---|
| a | Metadata only in prod, content in dev | **Common; the default in OTel** | OTel GenAI capture defaults to `NO_CONTENT` (PR #543, 2026-10-26); eve default table (eve 1.9.0, 2026-12-04, VERIFIED); Logfire `include_content=False` (undated); rig default `false` (VERIFIED 2026-12-02); OpenInference `OPENINFERENCE_HIDE_*` (fix #4109, 2026-10-23) | JS `dataCollection.genAI`/`mcp`; Py `data_collection["gen_ai"]`/`["mcp"]`; Laravel `data_collection.gen_ai`; Go `OTEL_..._CAPTURE_MESSAGE_CONTENT=SPAN_ONLY` in dev; Rust `.record_content_telemetry(cfg!(debug_assertions))` | Sentry defaults are the opposite of OTel's (content **on**) — product decision, not a bug |
| b | Per-tenant or per-customer opt-out per request (ZDR or enterprise contract) | **Common as a capability** | Sentry JS per-call functions (#26464, 2026-11-18); LangSmith `tracing_context`/`process_inputs` (undated); OpenAI Agents `RunConfig(trace_include_sensitive_data=False)`, and tracing is unavailable for OpenAI ZDR orgs (docs commit 2026-09-30); Helicone `Helicone-Omit-Request` headers; Datadog `annotation_context` + processor | JS built in (function `recordInputs`); Py `before_send_span` keyed on a `set_attribute` tag (custom); Laravel `before_send_transaction` (custom); Rust per-agent builder flag | **sdk:** Python and PHP have no per-call option; JS MCP is boolean only |
| c | Per-channel audience (Slack DM vs public) | **Niche (eve only)** | eve audience (fail-closed default since 0.44.0, 2026-08-21, REPORTED; docs VERIFIED 2026-12-04); Chat SDK exposes `channelVisibility`/`isDM` but no telemetry hook (chat@4.45.0, 2026-11-13) | JS + eve: override `tracePolicy`; JS without eve: `recordInputs: () => isPublicChannel(als.getStore())` | **sdk:** `Sentry.eveInstrumentation` overrides eve's audience default and records DMs |
| d | Regex or NER PII redaction before export | **Common; every vendor has a hook** | Langfuse `mask`/`mask_otel_spans`; LangSmith `create_anonymizer`, Presidio examples; Logfire `ScrubbingOptions(extra_patterns, callback)`; Braintrust `setMaskingFunction`; Datadog Sensitive Data Scanner + `register_processor`; LiteLLM Presidio `logging_only` (all undated, read 2026-12-05) | Server: default scrubbers (Relay 26.11.0) + advanced rule on `attributes.'gen_ai.input.messages'.value`. SDK: JS `beforeSendSpan` / `onSpanEnd`; Py `before_send_span`; Laravel `before_send_transaction`; Go/Rust Collector `redaction.blocked_values` | **sdk:** no masking callback for gen_ai content (Langfuse-style `mask`) in any Sentry SDK; Python removed `EventScrubber`. **product:** no spans dataset in the scrubbing UI; the docs omit JWT |
| e | Redact tool results (RAG docs, DB rows), keep prompts | **Niche but rising** | OTel gates `gen_ai.tool.call.result` and `gen_ai.retrieval.*` separately (2026-10/11); Grafana sanitizers; Pydantic AI PR #16185 (2026-12-04, open) | JS `beforeSendSpan` (or the Anthropic per-call fn on `execute_tool`); Py `before_send_span` | **sdk:** content comes back as a `tool` message in the **next** chat span's `gen_ai.input.messages`, so dropping `gen_ai.tool.call.result` alone leaks it. No SDK option separates tool results from prompts |
| f | Secrets in tool args (MCP, coding agents) | **Common concern, with incidents** | LiteLLM `Authorization` headers in OTel spans (2026-03-18, fixed 1.82.3); LangSmith `create_secret_anonymizer` (#3059, 2026-06-19); OpenAI Agents MCP log hardening (#3938, 2026-07-24); Langfuse #21233 (2026-12-01) | JS `dataCollection.mcp.inputs:false` or `wrapMcpServerWithSentry(server,{recordInputs:false})`; Py `data_collection={"mcp":{"inputs":False}}`; server `@bearer`/`@jwt` replace | **sdk:** no secret-pattern scrub for `gen_ai.tool.call.arguments` (Relay catches only bearer and JWT, not `sk-…` keys) |
| g | HIPAA/PCI; EU AI Act vs GDPR | **Common in healthcare** | AI Act Art. 12 (logging) and Art. 26(6) (deployers keep logs ≥ 6 months, subject to data-protection law), VERIFIED; Digital Omnibus in force 2026-07-27, high-risk duties delayed to 2027-12-02; EDPB Opinion 28/2024 (2024-12-17) and CNIL AI recommendations (EN 2026-01-05) stress minimisation (REPORTED); Langfuse HIPAA region (REPORTED). No LLM-specific PCI guidance found | Metadata-only + server scrubbing; keep the content log elsewhere | Not an example by itself; it justifies (a), (b) and (d) |
| h | Sample content (X % of traffic) | **Not seen as a vendor feature** | Vendors sample whole traces (Langfuse `sample_rate`, Datadog `DD_LLMOBS_SAMPLE_RATE`) | JS function `() => Math.random() < 0.1`, but inputs and outputs are decided separately and per span, not per conversation | Skip |
| i | Drop whole spans or conversations; hash user ids | **Common (dropping)**; hashing rarely documented | Langfuse `should_export_span`; OpenAI `tracing_disabled`; eve `emit:false`; OpenAI "hash the username or email" for `safety_identifier` (undated) | `tracesSampler`/`traces_sampler` (whole trace), `ignoreSpans`/`ignore_spans` (health checks), `dataCollection.userInfo:false` + `setUser({id: sha256(id)})` | None for dropping. Hashing is user code |
| j | Provider-side ZDR | **Common; paired with (b)** | OpenRouter `provider:{data_collection:"deny", zdr:true}` (can only tighten account rules); OpenAI ZDR; Anthropic ZDR per org (REPORTED) | Not Sentry. Pair in the (b) example: same tenant flag → `zdr:true` + no trace content | — |

---

## Part 3 — Recommendation: which cell shows which pattern

What the checker can assert in every case: spans still exist with `gen_ai.operation.name`, `gen_ai.request.model` and `gen_ai.usage.*`. Content attributes means `gen_ai.input.messages`, `gen_ai.output.messages`, `gen_ai.system_instructions`, `gen_ai.tool.call.arguments`, `gen_ai.tool.call.result` and `gen_ai.tool.definitions`.

1. **Metadata-only in prod, full content in dev.** **Background job: Python** (OpenAI or Anthropic), plus **Go** (adk-go).
   - Workflow: a nightly job summarises yesterday's support tickets. Content is on locally and off when deployed.
   - Python: `sentry_sdk.init(environment=ENV, data_collection={"gen_ai": {"inputs": ENV == "development", "outputs": ENV == "development"}})`.
   - Go: `OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT=SPAN_ONLY` only in dev. Note that `true` gives events only.
   - Rust alternative: `.record_content_telemetry(cfg!(debug_assertions))`.
   - Check: run twice. With `ENV=production`, the spans exist with token counts and none of the content attributes. With `development`, `gen_ai.input.messages` is present.
2. **Per-tenant opt-out (ZDR customers), decided per request.** **Chat in web app: JS** (Next.js + `openAIIntegration` or `vercelAIIntegration`), plus **Laravel**.
   - Workflow: B2B chat where tenants on a "no data retention" contract get no prompt logging, and their model calls are routed with OpenRouter `provider: { zdr: true, data_collection: "deny" }`.
   - JS: `Sentry.openAIIntegration({ recordInputs: () => !tenantStore.getStore()?.zdr, recordOutputs: () => !tenantStore.getStore()?.zdr, onSpanStart: (span) => span.setAttribute('tenant.id', tenantStore.getStore()?.id) })`. Requires ≥ 11.15.0.
   - Laravel: `data_collection.gen_ai` on, plus a `before_send_transaction` that unsets the content keys from each span's data when the `tenant.zdr` tag is set. This shows the gap (custom code).
   - Check: a request as tenant A (ZDR) produces spans with `tenant.id=A` and no content attributes. Tenant B gets content. The outgoing provider request body for A contains `"zdr":true`.
3. **Per-channel audience.** **Slack-style bot: JS + eve** (existing `slack-agent-eve`). No second language, because this pattern exists only in eve.
   - Workflow: content is recorded for public-channel threads; DMs and private channels are metadata only.
   - Config: `defineInstrumentation({ ...Sentry.eveInstrumentation({ dsn }), tracePolicy: ({ audience, environment }) => ({ emit: true, recordInputs: audience === 'public' || environment === 'development', recordOutputs: audience === 'public' || environment === 'development' }) })`.
   - Check: a DM fixture (`channel_type: im`) gives no content attributes; a public channel gives content. Both share `gen_ai.conversation.id`.
   - Also assert the negative: the bare `Sentry.eveInstrumentation()` records DM content. Today this is the documented setup, so it doubles as a regression test for the SDK gap.
4. **Regex PII redaction of prompts and replies.** **Classifier: Python** (ticket triage over customer emails), plus **Rust** (rig + OTel Collector).
   - Python: `before_send_span` rewrites the string values of the content attributes with email, phone and card regexes (or Presidio).
   - Rust: `.record_content_telemetry(true)` + Collector `redaction: { allow_all_keys: true, blocked_values: ["[\\w.+-]+@[\\w-]+\\.[\\w.]+", "\\+?\\d[\\d\\s-]{8,}\\d"] }`.
   - Server layer: "Use Default Scrubbers" on, plus an advanced rule on `attributes.'gen_ai.input.messages'.value` for phone numbers, which the defaults do not cover.
   - Check: the seeded `jane.doe@example.com`, `+1 415 555 0100` and `4111 1111 1111 1111` never appear in any attribute of any span, while the classification label does appear in `gen_ai.output.messages`.
5. **Secrets in MCP tool arguments.** **MCP server: JS**, plus **Python**.
   - Workflow: an internal MCP server whose `query_db` or `deploy` tools take connection strings or tokens as arguments. Keep tool results, hide arguments.
   - JS: `dataCollection: { mcp: { inputs: false, outputs: true } }`.
   - Python: `data_collection={"mcp": {"inputs": False, "outputs": True}}`.
   - Check: MCP spans keep `gen_ai.tool.name` and `mcp.method.name`; no `gen_ai.tool.call.arguments` appears; the seeded `sk-live-TEST…` is absent everywhere; `gen_ai.tool.call.result` is present.
6. **Drop opted-out users and pseudonymise identity.** **Multi-agent: Python**, plus **Laravel**.
   - Workflow: a user who turned off "help improve the product" produces no trace at all; everyone else is traced under a hashed user id. Health and readiness checks are ignored.
   - Python: `traces_sampler=lambda ctx: 0 if ctx.get("user_opted_out") else 1.0`, `ignore_spans=["GET /healthz"]`, `data_collection={"user_info": False}`, and `sentry_sdk.set_user({"id": sha256(user_id)})`.
   - Laravel: `traces_sampler` + `ignore_transactions`.
   - Check: the opted-out run sends zero spans. Other runs have `user.id` equal to a 64-hex hash, and the raw id or email never appears.
7. **Optional: redact retrieved records, keep the question.** **RAG: JS.**
   - Workflow: a support RAG bot whose `lookup_customer` tool returns CRM rows.
   - Config: `beforeSendSpan` deletes `gen_ai.tool.call.result` on `execute_tool` spans for that tool, **and** removes `role:"tool"` parts from `gen_ai.input.messages` on the following chat spans.
   - Check: the seeded CRM value appears in no attribute, while the user question is still in `gen_ai.input.messages`. This also catches the leak through the next chat span's input messages.

**Where a language can't do it:**
- Python and PHP: per-call content decisions need hand-written filter code.
- PHP 4.x: no span hook (only `before_send_transaction`).
- Go: nothing in the Sentry SDK covers this (OTel or Collector only).
- Rust: per-agent flag only; redaction through the Collector.
- Per-channel audience: eve (JS) only.

**Gaps to report** (class in brackets):
1. [sdk] `Sentry.eveInstrumentation` records DM and private content by default.
2. [sdk] No per-call option in Python 3.x or PHP, and MCP is boolean only in JS.
3. [sdk] No built-in masking callback for gen_ai content.
4. [sdk/framework] Tool results reappear in the next chat span's input messages.
5. [product] No spans dataset in Advanced Data Scrubbing; the docs omit JWT and `mcp.*` from the replace-only list, and do not mention the per-call functions.
6. [product] Laravel 4.x defaults to no content, while every other SDK defaults to content; examples must state this.
