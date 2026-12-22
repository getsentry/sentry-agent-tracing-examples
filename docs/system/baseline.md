# Baseline: the Sentry setup that is not manual

**Status:** draft, updated 2026-12-05. Evidence is in [`../research/2026-12-04/`](../research/2026-12-04/).

The baseline is the setup the Sentry docs ask every app of that kind to do:

- init with a DSN
- turning on traces and logs
- the documented preload, bundler plugin or framework hook

Code inside the baseline needs no marker. Everything else is a manual item ([`ledger.md`](ledger.md)).

## Rules

1. **Turning a signal on is baseline. Tuning it is not.** A trace sample rate of 1.0 and turning logs on are baseline. `environment`, `release`, `dataCollection`, `beforeSendSpan`, `ignoreSpans`, filtered integration lists, and setting an option to its default value are all manual items.
2. **A documented hook that connects a framework to Sentry is baseline**, when the Sentry docs for that framework require it. Examples: `withSentryConfig` for Next.js, `Sentry.eveInstrumentation()` for eve, `instrument(Sentry.createFlueInstrumentation())` for Flue. The root ledger table still shows which cells need such a hook, because an integration that is off by default is a product question.
3. **An opt-in integration added to `integrations: [...]` is a manual item**, class `sdk`. Example: Python's `TypeSafeIntegration()`. It is documented, but it is still a line an app must know to write.
4. **Flushing before exit** is baseline only where the SDK's getting-started page shows it for every app, as Go does with `defer sentry.Flush(...)`. Anywhere else it is a manual item.
5. **OpenTelemetry export to Sentry is baseline for Go and Rust** when the agent library emits OpenTelemetry `gen_ai` spans itself. That is the documented route there, and the gap shows up as failing contract checks instead.

## Per column

Each version was the latest release when its row was last updated, first on 2026-12-04. Re-check this table whenever a cell moves to a new major version.

| Column | Package (latest, date) | Baseline |
| --- | --- | --- |
| `js` (Node) | `@sentry/node` 11.24.0 (2026-12-07) | `Sentry.init({ dsn, tracesSampleRate: 1.0 })` in `instrument.mjs`, loaded with `node --import ./instrument.mjs app.mjs` (in v11, logs are captured automatically on usage, without `enableLogs`). AI libraries must load after `init`: since 11.0.0 `init` installs the module hook that the AI integrations depend on. A library imported before it is silently not traced. The AI integrations only install when tracing is on. |
| `js` (Next.js) | `@sentry/nextjs` 11.24.0 | The files the Sentry wizard creates: `instrumentation.ts`, `instrumentation-client.ts`, `sentry.server.config.ts`, `sentry.edge.config.ts`, `withSentryConfig` in `next.config.ts`, and `global-error.tsx`. Inside those files the same "signals on" rule applies. |
| `js` (eve) | `@sentry/node` 11.24.0 | `defineInstrumentation(Sentry.eveInstrumentation({ dsn }))`. It calls `init`, asks eve for full content, and sets the conversation id from eve's session id. Asking for full content overrides eve's own rule of recording no content in Slack DMs and private channels ([privacy pattern 3](privacy.md)). |
| `js` (Flue) | `@sentry/node` 11.24.0 | `instrument(Sentry.createFlueInstrumentation())` after `init`. |
| `js` (Cloudflare Worker / Alchemy) | `@sentry/cloudflare` 11.23.0 | Wrap the Worker with `Sentry.withSentry(...)` (`tracesSampleRate: 1.0`; v11 captures logs on usage) and build with Sentry's Vite plugin (`@sentry/vite-plugin`) when Alchemy builds the Worker (provisional pending software-factory Prototype P3; any extra Alchemy build glue beyond the Vite plugin stays a `framework` ledger entry). |
| `python` | `sentry-sdk` 3.0.2 (2026-11-30) | `sentry_sdk.init(dsn=..., traces_sample_rate=1.0)` plus the logs switch, `integrations=[LoggingIntegration()]` (3.x has no `enable_logs`). In 3.x, spans always stream and prompts and replies are recorded by default. |
| `laravel` | `sentry/sentry-laravel` 4.32.0 (2026-12-17) | `composer require sentry/sentry-laravel`, `php artisan sentry:publish --dsn=...`, the exception-handler line the install docs give, `SENTRY_TRACES_SAMPLE_RATE=1.0`, and the logs channel the docs give. `config/sentry.php` as published is baseline; any line changed from the published file is a manual item. The `laravel/ai` tracing switches (`tracing.gen_ai_*`) are on by default. Unlike every other SDK, 4.x records **no prompts or replies** unless `send_default_pii` or `data_collection.gen_ai` is set, so a Laravel cell that wants transcripts carries a ledger entry for it. 5.0.0-beta1 (2026-11-18) records them by default. |
| `php` | `sentry/sentry` 5.0.0 (2026-12-10) | `\Sentry\init(['dsn' => ..., 'traces_sample_rate' => 1.0, 'enable_logs' => true])`. Plain PHP has no AI instrumentation and starts no transaction for a CLI run, so every span is a manual item. That honest count is the point of the column. |
| `go` | `sentry-go` v0.50.0 (2026-10-08) | `sentry.Init(sentry.ClientOptions{Dsn: ..., EnableTracing: true, TracesSampleRate: 1.0, EnableLogs: true})` and `defer sentry.Flush(2 * time.Second)`. When the agent library emits OpenTelemetry spans (adk-go, anthropic-sdk-go), the tracer provider exports through `sentryotlp.NewTraceExporter(ctx, dsn)`, as the [Go OpenTelemetry docs](https://docs.sentry.io/platforms/go/tracing/instrumentation/opentelemetry/) show. |
| `rust` | `sentry` 0.49.6 (2026-11-16) | `let _guard = sentry::init((dsn, sentry::ClientOptions { traces_sample_rate: 1.0, ..Default::default() }));` for errors. When the agent library emits `gen_ai` spans (Rig), add a `tracing-opentelemetry` layer with the OTLP HTTP exporter, configured through `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` and `..._HEADERS` to point at the project's OTLP endpoint ([OTLP traces docs](https://docs.sentry.io/concepts/otlp/direct/traces/)). |

## What the baseline does not give you today

The gaps behind the most common manual items, as of 2026-12-04:

- **No API to set an agent name** for raw-client or Vercel AI SDK calls, in JS or Python. JS 11.15.0 (2026-11-19) added `onSpanStart`/`onSpanEnd` hooks, which can be used for it, but that is still manual.
- **The conversation id stays on AI spans.** `Sentry.setConversationId` (JS) and `sentry_sdk.ai.set_conversation_id` (Python) stamp only spans whose op starts with `gen_ai.`. Errors, logs and MCP spans never get it.
- **No `invoke_agent` or `execute_tool` spans for a hand-written tool loop** on a raw provider client. The exception is Anthropic's tool runner in JS (11.10.0 and 11.12.0).
- **MCP is traced on the server side only**, in both JS and Python.
