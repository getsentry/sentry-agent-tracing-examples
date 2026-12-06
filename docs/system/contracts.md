# Trace contracts

**Status:** draft, updated 2026-12-06. Once the checker exists, these become machine-readable files under `tools/checker/contracts/`. This page stays the readable source and links to them.

A contract is a list of checks on what a cell's SDK sends while a scenario plays. The checker evaluates every check against the captured data ([`checker.md`](checker.md)). Each check has a fixed id (a short kebab-case name), used in `example.yaml` and in ledger entries.

## Terms the checks use

All of these come from [sentry-conventions](https://github.com/getsentry/sentry-conventions) as of 0.35.0 (2026-11-20).

- **Model-call span:** `gen_ai.operation.name` is one of `chat`, `generate_content`, `text_completion`, `embeddings`, `decide` or `extract`, plus the deprecated `evaluate`. Sentry groups these as `gen_ai.operation.type = ai_client`.
- **Agent span:** `gen_ai.operation.name = invoke_agent`.
- **Tool span:** `gen_ai.operation.name = execute_tool`.
- **AI span:** any span with a `gen_ai.operation.name`, or with an op that starts with `gen_ai.`.
- **Turn:** one use of the entry point, as played by the scenario. Each scenario declares how many turns it plays (`turns:` in `example.yaml`), so the checker can tell one turn split across two traces from two turns. A `chat` turn is one HTTP request; a `background` turn is one run. The checker orders turns by the start time of their root span.
- **Error status:** the span's status is not ok. SDKs spell this differently: `internal_error`, `error`, or OTLP status code 2.

Check results:

- **skipped:** the check does not apply to this scenario. A check that names a scenario ("In `tool-failure`, ...") applies only there. A check about something the scenario may not produce, such as error events, applies only when the capture has one.
- **pass:** the check applies, held, and the capture had at least one thing for it to hold on.
- **fail:** the check found a span, event or log that breaks it, or the scenario needed something the capture lacks.
- **inconclusive:** the check applies, but the capture had nothing for it to look at. "Every agent span is named" on a capture with no agent spans is inconclusive, not a pass. Inconclusive never counts as a pass, so a scenario that sends nothing can't go green.

Check levels:

- **required:** a failure fails the cell, unless `example.yaml` lists it as an expected failure linked to a ledger entry.
- **pending:** waits for a product decision ([PRD, decisions](../examples-prd.md#product-and-conventions-decisions)). It is reported but never fails.
- **advice:** reported only.

## Checks every row shares

| Id | Level | Passes when |
| --- | --- | --- |
| `ai-spans-have-operation` | required | Every AI span has `gen_ai.operation.name`. |
| `model-calls-complete` | required | Every model-call span has `gen_ai.provider.name` and `gen_ai.request.model`. Every one with ok status also has `gen_ai.response.model` and `gen_ai.usage.input_tokens`, and, unless it is an `embeddings` call, `gen_ai.usage.output_tokens`. Token values must be above 0. A failed call is checked by `provider-error-is-issue` instead. emulate returns estimated usage on every reply, and live runs return real usage. |
| `token-math` | required | On each span: `cache_read.input_tokens` ≤ `input_tokens`, `reasoning.output_tokens` ≤ `output_tokens`, and `total_tokens` = input + output when `total_tokens` is present. These come from the conventions' "part of" notes. |
| `one-span-per-model-call` | required | No model-call span has another model-call span as an ancestor. This catches two emitters reporting the same call, which counts every token twice. |
| `agent-usage-adds-up` | advice | If an agent span carries token usage, it equals the sum over the model-call spans below it that belong to the same agent. The conventions allow usage on both levels and tell queries to filter by `ai_client`. The SDKs disagree: JS Vercel AI, LangGraph and Mastra put the sum on the agent span, while Python 3.x does not. |
| `agents-named` | required | Every agent span has `gen_ai.agent.name`, and the name is listed under `agents` in `example.yaml`. |
| `agent-name-on-children` | required | Every model-call and tool span with an agent-span ancestor carries that agent's `gen_ai.agent.name`. The docs say "should". |
| `tools-under-agent` | required | Every tool span has `gen_ai.tool.name` and an agent-span ancestor in the same trace. |
| `failed-tool-is-error` | required | In the `tool-failure` scenario, the failing tool's span has error status and `error.type`. Per the docs, this fills the Tool Errors widget. |
| `conversation-on-ai-spans` | required | Every AI span has `gen_ai.conversation.id`. |
| `conversation-boundary` | required | Turns share or differ in conversation id exactly as the row's scenario says. See each row below. |
| `transcript-has-user-message` | required | The first `chat`, `generate_content` or `text_completion` span of each conversation has a `role: "user"` message in `gen_ai.input.messages`. Decide spans have their own input shape, checked by `decision-content`. Conversations takes its title from it. This check is skipped in scenarios where a [privacy pattern](privacy.md) turns content off. |
| `turn-is-one-trace` | required | The capture has exactly as many traces with AI spans as the scenario declares turns. Each has one root, and that root is the row's entry kind. In the Board cell, a worker that continues the lead's trace is part of the lead's trace, so the count may be lower by the number of such workers; `cross-process-link` checks each worker's join. |
| `errors-in-turn-trace` | required | Every error event captured during a turn carries that turn's trace id. |
| `errors-carry-conversation` | pending | Every error event captured during a turn carries the turn's conversation id. Proposed key: tag `gen_ai.conversation.id`. |
| `logs-carry-conversation` | pending | Every log captured during a turn carries the turn's conversation id. Proposed key: attribute `gen_ai.conversation.id`. |
| `no-deprecated-attributes` | advice | No attribute the conventions mark deprecated is sent without its replacement. |

## Privacy checks

Cells that show a [privacy pattern](privacy.md) also run that pattern's checks. The full list is in [What the checker asserts](privacy.md#what-the-checker-asserts).

## Rows

Each row lists its entry kind, its scenarios, how it decides conversation boundaries, and its own checks. Every row has a `tool-failure` scenario, except `classifier`, whose decision call has no tools. In `tool-failure`, one tool call fails the way that tool really fails in the app. Each cell's README says which tool and why.

### `chat`: a chat assistant inside a web app

The agent runs inside an ordinary web app, beside its normal request tracing.

- **Entry:** an HTTP request (`http.server` root). With a browser frontend, the browser's request span is the parent, through distributed tracing.
- **Scenarios:**
  - `two-turns`: chat A turn 1, chat A turn 2, chat B turn 1.
  - `tool-failure`
  - `provider-error`: an emulate rule returns one HTTP 500 from the model API. Emulated mode only.
- **Conversation boundary:** one conversation per chat session id from the client. Turns 1 and 2 share an id; turn 3 has a different one.

| Id | Level | Passes when |
| --- | --- | --- |
| `app-spans-under-tool` | required | The database and HTTP spans a tool's code opens are descendants of that tool's span. |
| `provider-error-is-issue` | required | In `provider-error`, the failed model-call span has error status, and an error event is in the same trace. |

### `multi-agent`: an orchestrator with subagents or handoffs

- **Entry:** `http` or `cli`. For the Vercel Board cell, the lead's run and each worker's run are separate processes, so separate turns.
- **Scenarios:** `delegate` (the orchestrator hands work to at least two subagents) and `tool-failure` (the failure is inside a subagent).
- **Conversation boundary:** one id per run. `conversation-boundary` checks the orchestrator's spans only. Whether subagents share that id waits for decision P2 in the PRD, so it is checked by `subagent-conversation` at pending level.

| Id | Level | Passes when |
| --- | --- | --- |
| `distinct-agent-names` | required | At least two different `gen_ai.agent.name` values appear, all listed in `example.yaml`. |
| `subagent-nested` | required | Each in-process subagent's agent span is a descendant of the orchestrator's agent span, directly or through the tool span that started it, in the same trace. Board workers run in other processes and are checked by `cross-process-link` instead. |
| `handoff-order` | required | For frameworks with handoffs, the target agent's span starts after the source agent's last model call. A `gen_ai.handoff` span is allowed but not required: the op was deprecated in sentry-conventions, and sentry-python 3.0.0 removed it. |
| `subagent-conversation` | pending | Subagent spans carry the orchestrator's conversation id (decision P2). |
| `cross-process-link` | required, Board cell only | A worker's run in another process continues the lead's trace, or links to the lead's span with a span link. Vercel Board does not carry trace context (docs read 2026-12-05), so the cell either passes `sentry-trace` and `baggage` in the task's structured data (a ledger entry of class `framework`) or lists this check as an expected failure. |

### `background`: a headless agent run by a job

Examples: a PR reviewer in CI, a scheduled job, a queue worker. No person is waiting on it.

- **Entry:** `cli`, `queue` or `cron`. The root is the job's transaction or segment span, not `http.server`.
- **Scenarios:** `run` (two runs, one after the other) and `tool-failure`.
- **Conversation boundary:** one id per run, and a new id for each run.

| Id | Level | Passes when |
| --- | --- | --- |
| `delivered-before-exit` | required | The process ends on its own, and every span of the run still reaches the receiver: the root span arrives, no captured span's parent is missing, there is one model-call span for each model call the checker recorded, and one tool span for each tool call those recorded replies asked for. |
| `job-root` | required | The run's root span names the job, for example as a CLI command, a queue task or a cron monitor slug, not a generic `default`. |

### `channel-bot`: a bot in long-lived chat threads

Example: a Slack bot. A conversation lasts days, and each message arrives as a separate webhook, possibly to a different process.

- **Entry:** `webhook` (`http.server` root for the platform's event request).
- **Scenarios:**
  - `thread`: thread A message 1, thread A message 2 (sent to a freshly started process), thread B message 1.
  - `tool-failure`
- **Conversation boundary:** one conversation per platform thread. Thread A's two messages share an id across processes; thread B has a different one.

| Id | Level | Passes when |
| --- | --- | --- |
| `user-on-turn` | pending | The first AI span of each turn carries `user.id` (or `user.email`/`user.name`). The Conversations User column reads it from the earliest span (decision P4). |

### `rag`: an agent that retrieves before it answers

- **Entry:** `http` or `cli`.
- **Scenarios:** `answer` (the question needs retrieved documents) and `tool-failure` (the vector store is unreachable).
- **Conversation boundary:** as `chat`.

| Id | Level | Passes when |
| --- | --- | --- |
| `query-embedded` | required | An `embeddings` model-call span for the user's query is in the turn's trace. |
| `retrieval-traced` | required | A retrieval span is in the trace: preferably a memory span (op `gen_ai.memory.client`, `gen_ai.operation.name = search_memory`, `gen_ai.memory.store.id` set). Otherwise a database span with `db.system.name`. The conventions have no retrieval or vector-database span (decision P6). |
| `retrieval-before-answer` | required | The retrieval span ends before the model call that uses its results starts. |

### `mcp`: an agent calling its own MCP server

Both ends are traced. The cell's language is the server's language. JS and Python cells also write the client in that language. Go and Rust cells use the shared JS reference client in `tools/checker/mcp-client/`, which tests trace propagation across languages.

- **Entry:** the client's `cli` run. The server is reached over Streamable HTTP, so trace headers can cross.
- **Scenarios:** `call-tools` (two tool calls) and `tool-failure` (the server's tool returns `isError`).
- **Conversation boundary:** one id per client run.

| Id | Level | Passes when |
| --- | --- | --- |
| `client-tool-span` | required | The client side has a tool span for each MCP tool call, with `gen_ai.tool.name`. No SDK traces the MCP client today, so cells list this as an expected failure until one does. |
| `server-in-client-trace` | required | The server's `mcp.server` span is in the client's trace, as a descendant of the client's tool span, or of the client's root span if the client has no tool span. |
| `mcp-tool-error` | required | In `tool-failure`, the server span has error status and `error.type = "tool_error"`, and so does the client tool span if there is one. The conventions replaced `mcp.tool.result.is_error` with this. |

### `classifier`: a fixed-answer decision that gates an agent, plus a judge

One app covers gates, routers, guardrails and judges: each one asks a fixed-answer question and then branches. The cell uses a decision API, such as the AI SDK `experimental_decide`, OpenAI `decisions.create`, or `laravel/ai` `Classification`, because only those produce a `gen_ai.decide` span. A structured-output classifier, such as `Output.choice` or instructor, shows up as an ordinary chat span. The cell's README explains this difference.

- **Entry:** `http`.
- **Scenarios:**
  - `route`: classify, then run the chosen department's agent, then judge the reply.
  - `out-of-scope`: the gate says no, so no agent runs and a canned reply is sent.
  - `provider-error`
- **Conversation boundary:** as `chat`.

| Id | Level | Passes when |
| --- | --- | --- |
| `decision-span` | required | Exactly one decide span runs before the agent: op `gen_ai.decide` and `gen_ai.operation.name = decide`. Laravel emits the deprecated `gen_ai.evaluate`; its cell lists this check as an expected failure. |
| `decision-before-agent` | required | The decide span is a sibling of the agent span under the request span, and ends before the agent span starts. If a router runs inside the agent, the decide span is instead a child of the agent span, next to the chat span it routes to. |
| `decision-content` | required | `gen_ai.input.messages` parses to the questions, and `gen_ai.output.messages` parses to an answer for every question. A choice answer is one of the allowed options, and confidence is between 0 and 1. |
| `judge-after-agent` | required | A second decide span starts after the agent span ends, with the same parent and the same conversation id. |
| `out-of-scope-no-agent` | required | In `out-of-scope`, the decide span has ok status, there is no agent span, and there is no error event. A "no" answer is not an error. |
| `provider-error-is-issue` | required | As in `chat`, for the decide span. |

### `coding-factory`: owned by the factory work

The software factory example proposes its own row contract here, using the same format and the shared checks above.
