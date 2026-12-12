# Privacy patterns

**Status:** draft, 2026-12-05. Evidence: [`../research/2026-12-05/privacy.md`](../research/2026-12-05/privacy.md).

Every Sentry SDK except sentry-laravel 4.x records prompts, replies and tool data by default. Real apps then cut that back, with Sentry's data-collection options or with their own filters. This page lists the patterns teams actually use as of November 2026, which example shows each one, the exact Sentry setting, and what the checker asserts.

Each privacy setting in an example is a manual item in the [ledger](ledger.md):

- **Class `app`:** the decision itself, for example "this tenant opted out".
- **Class `sdk`:** any custom code the decision needs because the SDK has no option for it. For example, Python has no per-request switch, so it needs filter code.

## The patterns

Each pattern has evidence that real teams use it. The [research](../research/2026-12-05/privacy.md) also covers patterns we left out: content sampling has no vendor feature, and HIPAA or EU AI Act rules explain why teams redact but don't add a workflow of their own.

| # | Pattern | How common (dated evidence) | Main example | Second example |
| --- | --- | --- | --- | --- |
| 1 | **Content only outside production.** Development and staging record prompts; production records only metadata: model, tokens, timing, errors. | Common. It is OpenTelemetry's default: `OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT` defaults to no content (semantic-conventions-genai, 2026-10-26). eve, Rig, Logfire and OpenInference all ship this switch. | `background/go-adk` | `background/laravel-ai-queue` |
| 2 | **Per-customer opt-out, decided per request.** Customers on a zero-retention contract, or who opted out, get no content recorded. The same request asks the model provider for zero retention too. | Common capability: LangSmith per request, OpenAI Agents `trace_include_sensitive_data`, Helicone omit headers. Sentry JS has had per-call functions since 11.15.0 (2026-11-19). OpenRouter has `provider: { zdr: true, data_collection: "deny" }`. | `chat/js-ai-sdk` | `chat/laravel-ai` |
| 3 | **Per-channel audience.** A Slack bot records content in public channels but not in DMs or private channels. | Niche: only eve has it, with audiences `public` / `private` / `unknown` (eve 1.9.0, 2026-12-04). It matters because the one-line Sentry setup breaks it (below). | `channel-bot/js-eve` | none; the pattern exists only in eve |
| 4 | **PII redaction of prompts and replies.** Emails, phone numbers and card numbers are masked before data leaves the app, and again on Sentry's servers. | Common: every vendor has a hook (Langfuse `mask`, LangSmith anonymizer, Logfire scrubbing, Braintrust masking, Datadog Sensitive Data Scanner, LiteLLM with Presidio). | `classifier/python-typesafe` (triage of customer emails) | `background/rust-rig` (OpenTelemetry Collector `redaction` processor) |
| 5 | **Secrets in MCP tool arguments.** Tool arguments, which can hold tokens and keys, are never recorded; tool names and results are. | Common concern with real incidents: LiteLLM leaked `Authorization` headers into spans (2026-03-18). LangSmith shipped a secret anonymizer (2026-06-19). | `mcp/js-mcp-sdk` | `mcp/python-fastmcp` |
| 6 | **Drop opted-out users; pseudonymous user ids.** Some users send no traces at all. Everyone else is identified by a hash, not a raw id or email. | Dropping is common (Langfuse `should_export_span`, OpenAI `tracing_disabled`, eve `emit: false`); hashing is less documented (OpenAI's `safety_identifier` guidance). | `multi-agent/python-openai-agents` | `rag/php-neuron` |
| 7 | **Redact retrieved customer records, keep the question.** RAG documents and database rows returned by tools are removed, while the user's question and the answer stay. | Niche but rising: OTel gates tool results separately (2026-10/11); a pydantic-ai change for this was opened 2026-12-04. | `rag/js-ai-sdk-rag` | `rag/python-langchain` |

## Sentry settings per pattern

| # | Example | Setting |
| --- | --- | --- |
| 1 | `go-adk` | `OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT=SPAN_ONLY` only when `SENTRY_ENVIRONMENT=development`. adk-go reads the older variable name. `true` would send content as log events, which Sentry's span views don't show. |
| 1 | `laravel-ai-queue` | `data_collection.gen_ai` on only in development. sentry-laravel 4.x already records no content unless `send_default_pii` or `data_collection` turns it on, so this example shows the opposite default from every other SDK. |
| 2 | `js-ai-sdk` | `Sentry.vercelAIIntegration({ recordInputs: (call) => !currentTenant().zdr, recordOutputs: (call) => !currentTenant().zdr })`. The function runs when the call starts, in the request's async context. `onSpanStart` adds `tenant.id`. The model request for that tenant sends `provider: { zdr: true, data_collection: "deny" }`. Needs `@sentry/node` 11.15.0 or later. |
| 2 | `laravel-ai` | `data_collection.gen_ai` on, because sentry-laravel 4.x records no content by default. Then, since no per-request option exists, a `before_send_transaction` callback strips content attributes from AI spans of tenants marked `zdr`. The same callback runs as `before_send`, since an error event copies the span's data and the exception message can quote the prompt, and a `before_send_log` callback clears the log body for those tenants. The callbacks are ledger entries of class `sdk`. |
| 3 | `js-eve` | `defineInstrumentation({ ...Sentry.eveInstrumentation({ dsn }), tracePolicy: ({ audience }) => ({ emit: true, recordInputs: audience === "public", recordOutputs: audience === "public" }) })`. The check plays a DM and a public-channel message in the same environment. Without the override, `Sentry.eveInstrumentation()` asks for full content everywhere and records Slack DMs. |
| 4 | `python-typesafe` | `before_send_span` rewrites the string values of the content attributes with email, phone and card patterns. On the server: the project's "Use Default Scrubbers" setting, which since Relay 26.11.0 (2026-11-15) masks emails, card numbers, IBANs, US SSNs and bearer tokens inside `gen_ai.*` content. Plus one advanced rule on `attributes.'gen_ai.input.messages'.value`. |
| 4 | `rust-rig` | `.record_content_telemetry(true)` on the agent, with an OpenTelemetry Collector between the app and Sentry: `redaction` processor with `allow_all_keys: true` and `blocked_values` for emails and phone numbers. |
| 5 | `js-mcp-sdk` | `dataCollection: { mcp: { inputs: false, outputs: true } }`. |
| 5 | `python-fastmcp` | `data_collection={"mcp": {"inputs": False, "outputs": True}}`. |
| 6 | `python-openai-agents` | `traces_sampler` returns 0 for opted-out users; `before_send` and `before_send_log` drop opted-out users' errors and logs; `ignore_spans=[{"attributes": {"url.path": "/healthz"}}]` (a span name such as `GET /healthz` does not match); `data_collection={"user_info": False, "stack_frame_variables": False}`; `sentry_sdk.set_user({"id": sha256(user_id)})`. `user_info: False` also drops the id that `set_user` sets, so the hashed id does not reach Sentry in sentry-sdk 3.1.0. |
| 6 | `php-neuron` | `traces_sampler` returns 0 for opted-out users; `\Sentry\configureScope` with a hashed user id. sentry-php 4.x has no `ignore_spans` or `before_send_span`. |
| 7 | `js-ai-sdk-rag` | `beforeSendSpan` removes `gen_ai.tool.call.result` from the retrieval tool's spans, **and** the matching tool message from `gen_ai.input.messages` of the next model call. Removing only the first leaks the records, because the SDKs send tool results again as input to the next model call. |
| 7 | `python-langchain` | `before_send_span` doing the same two removals. |

## What the checker asserts

A cell lists its patterns in `example.yaml`, with the scenarios that exercise them:

```yaml
privacy:
  - pattern: per-customer-opt-out
    off: zdr-tenant          # scenario where content must be absent
    on: regular-tenant       # scenario where content must be present
    seeded: ["sk-live-test-4242", "jane.doe@example.com"]  # values that must never be sent
```

"Content attributes" means `gen_ai.input.messages`, `gen_ai.output.messages`, `gen_ai.system_instructions`, `gen_ai.tool.call.arguments`, `gen_ai.tool.call.result`, and `mcp.request.argument.*`.

| Id | Level | Passes when |
| --- | --- | --- |
| `content-off-keeps-spans` | required | In the `off` scenario, the AI spans still exist with operation, model and token counts, and carry none of the content attributes the pattern turns off. Not run for pattern 6, whose `off` scenario is the opted-out user and is checked by `opted-out-sends-nothing`. |
| `content-on-elsewhere` | required | In the `on` scenario, the same spans carry their content. This proves the cell didn't pass by recording nothing. |
| `seeded-values-absent` | required | No seeded value appears anywhere in the raw captured bytes: span attributes, events, logs, breadcrumbs or request data. In the `scrub-probe` scenario, the seeded email may appear only in the content attributes of the spans that `server-scrubbing` reads back; anywhere else it still fails. |
| `opted-out-sends-nothing` | required | Pattern 6: the opted-out user's run sends no spans or transactions. |
| `opted-in-sends` | required | Pattern 6: the opted-in user's run, in the same cell, does send its spans. This proves the cell didn't pass by sending nothing for anyone. |
| `user-id-pseudonymous` | required | Pattern 6: `user.id` is a 64-character hex string, and the raw id appears nowhere. |
| `server-scrubbing` | live only | Pattern 4: a separate `scrub-probe` scenario runs with the client-side redaction turned off, so the local capture shows the seeded email leaving the app. Reading those spans back through the Sentry API shows it masked. This proves Sentry's servers did the masking. The local receiver can't check it alone. |

## Gaps found

These go into the [PRD backlog](../examples-prd.md#seed-backlog).

- **[sdk] `Sentry.eveInstrumentation()` records Slack DMs.** Its trace policy always asks for full content, which overrides eve's own default of metadata only for private audiences (`server-utils/src/eve.ts:85`, develop 2026-12-05).
- **[sdk] Only JS can decide per call.** Python 3.x removed the per-integration switch, and sentry-php and sentry-laravel have none. JS MCP options are booleans only.
- **[sdk] No masking hook for AI content in any SDK,** like Langfuse's `mask`. Python 3.0 removed `EventScrubber`.
- **[sdk/framework] Tool results come back as input to the next model call,** so no SDK setting can separate "record prompts" from "record tool results".
- **[product] The data-scrubbing settings page has no spans option.** A rule on span attributes must be typed by hand.
- **[product] The [AI agents privacy doc](https://docs.sentry.io/product/agents/privacy/)** doesn't cover JWT scrubbing, the MCP switches, or the JS per-call functions.
- **[product] Defaults differ.** sentry-laravel 4.x records no content by default, while JS, Python and Laravel 5.0 do. OpenTelemetry's default is no content.
