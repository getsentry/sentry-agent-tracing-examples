# What Sentry gets from each example

Use the [catalog](../README.md#choose-an-example) to find an app. To see which code you need to write yourself, compare these examples.

| What are you building? | What to compare |
| --- | --- |
| A chat with tools | The [Mistral terminal app](../mistral-support/README.md#how-tracing-works) gets model spans automatically. Its optional helpers add the agent and the local lookup. [Anthropic in Go](../examples/chat/go-anthropic/README.md#how-tracing-works) records all three through its tool runner. |
| A worker or service | [Go and Rust](#go-and-rust) show where a framework stops tracing and an app starts. The [coding factory](../examples/coding-factory/js-pi-durable/README.md#how-tracing-works) follows a Sentry issue from a webhook through several agent runs, even after a restart. |
| A conversation that crosses a boundary | [Slack, queues, retrieval and MCP](#channel-background-retrieval-mcp-and-board) show how to pass trace IDs between services and keep private text out of traces. |
| A chat, email router or agent handoff | The [first eight examples](#summary-for-the-first-eight-examples) compare traces, errors, logs and metrics across JavaScript, Python and PHP. |

A local run shows what the app sent. To see what Sentry stored, what you can search for and how a transcript reads, see [the hosted results](../tools/checker/outcomes.md).

## Summary for the first eight examples

These counts come from local runs on December 11, 2026. The model replies were scripted. Each name in backticks next to a workaround refers to an entry in [the checker’s records](../tools/checker/ledger/apps/), which explains why the app needs that code.

| Signal | Out of the box | Still missing |
| --- | --- | --- |
| **Traces** | The integrations create spans for agents, model calls and tools. The Python router explicitly enables TypeSafe. Laravel requires a setting to record prompts. | Old attribute names in Python, no agent names in the AI SDK, merged model calls in Mastra, and lost failed tools in Laravel. Details per example below. |
| **Errors** | 6 examples have a failing-model scenario, and each reports the failure as an error in the right trace. In the Next.js chat it has to be reported by hand. The Python multi-agent example reports it too, but drops it on purpose for users who opted out. Mastra has no such scenario; its failed tool is reported. | Only the Next.js chat explicitly added the conversation ID to errors in this run. Use the trace ID to look up an error when the conversation ID is missing. |
| **Logs** | Laravel sends every error as a log once logs are on. The Python router and multi-agent apps log a warning when a request fails. The other apps log nothing. Python's basic setup sends no logs at all until `LoggingIntegration()` is added. | No log carries the conversation id unless the app adds it, as the Next.js chat does. When Uvicorn shuts down, Python can lose the last batch of logs. Both Python apps that log flush on shutdown (`flush-on-exit`). |
| **Metrics** | Nothing. All three SDKs have a metrics API, but no example calls it and no SDK sends AI metrics by itself. | The checker can't read metrics, and the rules don't ask for any. Token use and cost exist only as span attributes. |

Errors and logs also carry private data. In 3 examples, error reports or logs sent text that the example kept out of traces. That is fixed and tested; see each example's privacy row.

## chat/js-ai-sdk (Next.js, `@sentry/nextjs` 11.24.0)

| Signal | Out of the box | We added, and why | Still missing |
| --- | --- | --- | --- |
| Traces | Agent, model-call and tool spans from `vercelAIIntegration`. HTTP and database spans. | `function-id`: names the agent's function, the only name the SDK reads. `conversation-id`. `fake-payment-span`: shows the payment call as a span. | No agent name (`no-agent-name`). A failed tool has no error type (`no-tool-error-type`). |
| Errors | Server errors that reach Next.js. | `streamtext-on-error`: the AI SDK catches stream failures, so they are reported by hand. `route-error-boundary`, `cart-action-errors`: errors the app catches itself. `conversation-on-errors`: copies the conversation id onto errors. | Without the additions above, a failed model call is never reported. |
| Logs | Nothing; the app has to log. | `refund-log`, `cart-updated-log`: two business logs. `conversation-on-logs`: adds the conversation id. | — |
| Metrics | Nothing. | — | — |
| Privacy | — | `per-customer-opt-out`: no prompts or replies for zero-retention customers. Since 2026-12-11 it also removes error text and the failed span's status message, which can quote the customer. The `provider-error-zdr` scenario proves it. | — |

## chat/python-pydantic-ai (`sentry-sdk` 3.1.0)

| Signal | Out of the box | We added, and why | Still missing |
| --- | --- | --- | --- |
| Traces | Agent, model-call and tool spans. | `conversation-id`: pydantic-ai already knows the conversation id, but the SDK doesn't read it. | The user's message is written under an old name, so Sentry's conversation view shows none (`no-input-messages`). A failed tool has no error type (`no-tool-error-type`). |
| Errors | A failed model call is reported in the right trace. | — | No conversation id on the error. A failed tool sends no error report, because the agent recovers; this is by design (decision P14 in the PRD). |
| Logs | Turned on with `LoggingIntegration()`. The app logs nothing, so none are sent. | — | — |
| Metrics | Nothing. | — | — |

## chat/laravel-ai (`sentry/sentry-laravel` 4.31.0)

| Signal | Out of the box | We added, and why | Still missing |
| --- | --- | --- | --- |
| Traces | Agent, model-call and tool spans, without prompts or replies. | `record-content`: 4.31.0 records no prompts unless told to (5.0.0-beta1 does by default). `no-raw-content`: that setting also turns on user details and request bodies, so they are turned back off. | A failed tool's span is lost (`failed-tool-lost`; fix in [sentry-laravel#1287](https://github.com/getsentry/sentry-laravel/pull/1287)). A failed model call has no prompt (`failed-call-no-prompt`). |
| Errors | Reported by the exception handler, in the right trace. | — | No conversation id on the error. |
| Logs | On (baseline). Laravel logs every error, so each error also arrives as a log: 1 per error in `tool-failure` and `provider-error`. | — | No conversation id on the log. |
| Metrics | Nothing. | — | — |
| Privacy | — | `per-customer-opt-out`: for zero-retention customers, removes content from spans, and since 2026-12-11 also error messages and log text. The `provider-error-zdr` scenario has the provider quote the customer's email, and the email doesn't reach Sentry. | — |

## classifier/js-ai-sdk-decide (`@sentry/node` 11.26.0)

| Signal | Out of the box | We added, and why | Still missing |
| --- | --- | --- | --- |
| Traces | The routing decision (`gen_ai.decide`), the chosen agent's spans, and the judge's decision. | `conversation-id`. `flush-on-exit`: the SDK doesn't send its last batch of spans when the server is stopped. | No agent names, so the billing and technical agents look the same (`no-agent-name`). |
| Errors | A failed model call is reported in the right trace. | — | No conversation id on the error. |
| Logs | Nothing; the app logs nothing. | — | — |
| Metrics | Nothing. | — | — |

## classifier/python-typesafe (`sentry-sdk` 3.1.0)

| Signal | Out of the box | We added, and why | Still missing |
| --- | --- | --- | --- |
| Traces | The agents' spans. | `typesafe-integration`: the SDK ships the TypeSafe integration but doesn't turn it on, so there are no decision spans without it. `conversation-id`. | The user's message is under an old name (`no-input-messages`). |
| Errors | A failed decision is reported in the right trace. | — | No conversation id on the error. |
| Logs | Turned on with `LoggingIntegration()`. The app logs a warning when triage fails, which quotes the provider's error. | `flush-on-exit`: uvicorn stops in a way that skips the SDK's last send, so the app flushes on shutdown. | — |
| Metrics | Nothing. | — | — |
| Privacy | — | `no-raw-email`: no request bodies or local variables, which hold the email as it arrived. `pii-redaction`: masks emails, card numbers and phone numbers in AI spans. Since 2026-12-11 it also masks them in error reports and logs, and covers international phone numbers. The `provider-error` scenario has the provider quote the email and phone numbers, UK number included, and none of them reaches Sentry. The app's warning log quotes them too, and they are masked there as well. | — |

## classifier/laravel-ai-classify (`sentry/sentry-laravel` 4.31.0)

| Signal | Out of the box | We added, and why | Still missing |
| --- | --- | --- | --- |
| Traces | Decisions and agent spans, without content. | `record-content`: turns on questions and answers, and turns request bodies back off. `conversation-id`. | Decisions use the old span name `gen_ai.evaluate` (`deprecated-evaluate`), so Sentry doesn't show them as decisions. |
| Errors | Reported in the right trace. | — | No conversation id on the error. |
| Logs | On. Each error also arrives as a log. | — | No conversation id on the log. |
| Metrics | Nothing. | — | — |

## multi-agent/js-mastra (`@sentry/node` 11.26.0)

| Signal | Out of the box | We added, and why | Still missing |
| --- | --- | --- | --- |
| Traces | One span per agent, with its tools and helper agents. | `conversation-id`. `flush-on-exit` (see above). | All of an agent's model calls are merged into one span (`one-chat-span-per-agent`). Messages are in Mastra's own format, which Sentry can't display (`message-format`). Tool spans have no agent name (`no-agent-name-on-tools`). |
| Errors | A failed tool is reported in the right trace. | — | No conversation id on the error. |
| Logs | Nothing; the app logs nothing. | — | — |
| Metrics | Nothing. | — | — |

## multi-agent/python-openai-agents (`sentry-sdk` 3.1.0)

| Signal | Out of the box | We added, and why | Still missing |
| --- | --- | --- | --- |
| Traces | Agent, handoff, model-call and tool spans. | `conversation-id`. `user-on-spans`: turning off user info also drops the user id the app sets. | The user's message is under an old name (`no-input-messages`). A failed tool has no error type (`no-tool-error-type`). |
| Errors | A failed model call is reported (seen in `opted-out-error` before the opt-out filter drops it). | — | A failed tool sends no error report (by design, decision P14). |
| Logs | Turned on, at warning level and above: uvicorn's info-level access logs carry client IP addresses. The app logs a warning when a trip fails. | `flush-on-exit` (see the router above). | — |
| Metrics | Nothing. | — | — |
| Privacy | — | `drop-opted-out`: an opted-out user sends no traces; since 2026-12-11 also no errors or logs. `no-frame-variables`: an error's local variables held the user's whole prompt. `no-raw-user`, `hashed-user`: no IP address, and a hashed user id. The `opted-out-error` scenario proves an opted-out user's failed request sends nothing. | — |

## Channel, background, retrieval, MCP and Board

Each guide links to the code and explains which traces you can reproduce locally. Board requires a paid model call. The Slack guide separates the current lunch demo from the older ordering bot tested on hosted Sentry.

| Example | What the SDK gives us | What the app adds or still needs |
| --- | --- | --- |
| [Eve on Slack](../examples/channel-bot/js-eve/) | AI calls and workflow steps | The lunch bot records message text only in public channels and excludes HTTP bodies. A tool can appear beside the step that requested it. |
| [Flue review](../examples/background/js-flue/) | Agent, model and tool spans | Flush before process exit. Delegated runs can still show the lead's name. |
| [Laravel queue](../examples/background/laravel-ai-queue/) | Queue transactions, model calls and tool starts | Finish failed tool spans, keep each job separate and disable production content. |
| [Plain PHP](../examples/background/php-openai/) | The PHP tracing API | Start a transaction per parcel and instrument the agent, OpenAI client and lookup. |
| [AI SDK retrieval](../examples/rag/js-ai-sdk-rag/) | Agent, model, embedding, tool and PostgreSQL spans | Hide private notes while preserving the question and answer. Agent names and failed tool types are missing. |
| [LangChain retrieval](../examples/rag/python-langchain/) | Agent, model, tool and embedding spans | Trace the database query and filter private results. Embedding spans lack the agent name. |
| [Neuron AI](../examples/rag/php-neuron/) | The PHP tracing API | Trace the Neuron events, embeddings and database calls. Opted-out requests send no telemetry. |
| [JavaScript MCP](../examples/mcp/js-mcp-sdk/) | Client tools and server requests | Suppress tool arguments and HTTP bodies. Mark returned tool errors on the client. |
| [Python MCP](../examples/mcp/python-fastmcp/) | Client tools and server requests | Suppress arguments, local variables and bodies. Mark returned errors on both sides. |
| [Vercel Board](../examples/multi-agent/js-board/) | AI SDK spans in each process | Pass trace context through tasks, name each process's agent and record the tool exception type. |

## Go and Rust

| Example | What comes from the libraries | What the app adds |
| --- | --- | --- |
| [Go chat](../examples/chat/go-anthropic/) | Anthropic emits agent, model and tool spans. | Trace the HTTP request and order query, pass the chat ID, opt into content for scripted turns and attach a sanitized provider error and log to the failing trace. |
| [Go stock checks](../examples/background/go-adk/) | ADK traces model calls and tools. | Give each job a trace, copy the session ID onto child spans, serialize messages for search and keep production prompts private. |
| [Rust dispatch](../examples/background/rust-rig/) | Rig emits model and tool spans. | Trace each job and its agent. Filter events and use a local Collector to mask personal data, convert token counts and mark failed tools. |
| [Go MCP](../examples/mcp/go-mcp-sdk/) and [Rust MCP](../examples/mcp/rust-rmcp/) | The shared JavaScript agent traces the client tool calls. | Continue the incoming trace in each server handler. Record a returned tool error on both sides even if the HTTP response succeeds. |

The provider outage is scripted offline. The two workers and both MCP servers exercise failed tools without requiring a separate exception event. None of these examples exercises application metrics.

## What the checker does and doesn't verify

- **Traces.** The [checks for each task](system/contracts.md) describe which steps must arrive and how they connect.
- **Errors.** In the chat and email examples, a simulated provider failure should produce an error on the request's trace. Privacy checks look for test data that should have stayed out of error reports.
- **Logs.** The privacy checks also inspect logs. A passing run alone doesn't tell you whether logging was enabled.
- **Finding an error or log later.** The checker reports whether a conversation ID is present and, in live runs, whether searching by that ID works. These checks are marked `pending`, so a failure can appear in a passing run. [See a log search that missed all 20 records.](../tools/checker/outcomes.md#logs-how-do-i-find-them)
- **Metrics.** The receiver ignores application metrics. Model usage and cost come from spans.
