# Plan a meetup across processes with Vercel Board

## What it is

You ask "Can we host a meetup for 40 people?" A planner agent posts one task for a venue desk and one for a catering desk on a [Vercel Board](https://www.npmjs.com/package/@vercel/board). Each desk is a separate Node process that claims its task, checks capacity with a tool and writes back an answer. The planner reads both answers and replies with one summary. In Sentry, the planner and both desks appear in one trace, even though they ran in three processes.

The lesson is cross-process delegation. Board moves the work between processes but not the trace. This example copies the Sentry trace headers into the task labels so each desk continues the planner's trace.

**This example is live only.** There is no offline check because the checker has no stand-in for Board. Every run calls a real model through OpenRouter, which costs money, and sends to a real Sentry project. Board itself runs on your machine. It uses the SDK's local SQLite backend in a temporary folder and needs no Vercel project. To try it, go to [Run it for real](#run-it-for-real). It needs Node 24 or later, pnpm, an OpenRouter key and a Sentry DSN.

### Handoffs and delegation

The three multi-agent examples split work in different ways, and the trace shape follows.

- **Delegation in one process.** In the [Mastra example](../js-mastra/README.md), the planner calls each helper agent as a tool and waits for its answer. Each helper's span sits inside the planner's tool span.
- **Handoff.** In the [OpenAI Agents example](../python-openai-agents/README.md), the planner passes the whole conversation to the next agent and stops. The agents appear one after another, side by side under the request.
- **Delegation across processes.** Here the planner's tool call posts tasks and starts two worker processes. Nothing links them in Sentry unless the app carries the trace context across. With the labels, each worker's spans sit under the planner's `consult` tool call.

### How tracing works

- **Automatic.** Sentry's Vercel AI integration traces the agent, model calls and tools inside each Node process. [`instrument.mjs`](instrument.mjs) turns it on and loads before the AI SDK in all three processes. `@sentry/node` records prompts and replies by default.
- **App code.** The [planner](planner.ts) starts a `plan meetup` span, sets a conversation ID, and puts the trace headers into the task labels with [`traceLabels`](trace-labels.ts). Each [worker](worker.ts) reads them back with `traceContext` and calls `Sentry.continueTrace` before it runs its agent. Hooks in [`instrument.mjs`](instrument.mjs) add the agent name and the exception type of a failed lookup.
- **Delivery.** Each process calls `Sentry.close` before it exits, so a short-lived worker still sends its spans.

To copy this pattern into your app, take these pieces.

1. Load [`instrument.mjs`](instrument.mjs) with `node --import` in every process that runs an agent.
2. In the process that creates a task, call `Sentry.getTraceData()` and store `sentry-trace` and `baggage` with the task. Board limits a label to 256 characters, so [`trace-labels.ts`](trace-labels.ts) splits `baggage` across numbered labels.
3. In the process that claims a task, wrap the work in `Sentry.continueTrace` with those values.
4. Set the same conversation ID in both processes with `Sentry.setConversationId`.

Skip what only the checker needs. The `CHECKER_EVIDENCE_FILE` blocks in the planner and the worker write a record for the checker, and [`trace-labels.test.ts`](trace-labels.test.ts) tests the label split.

Labels are visible to anyone who can read the board. Keep credentials and private data out of them. To keep prompts and replies out of Sentry, set the `recordInputs` and `recordOutputs` options of the Vercel AI integration, as the [privacy guide](../../../docs/system/privacy.md) shows.

## Scenarios

Run each command from this folder after you export the variables in [Run it for real](#run-it-for-real).

| Scenario | What it plays | Command |
| --- | --- | --- |
| `delegate` | Both desks answer. The venue has 60 seats and catering can serve 45. | `pnpm scenario delegate` |
| `tool-failure` | The catering catalog is offline. The venue task completes, the catering lookup throws and the worker marks its task failed. | `pnpm scenario tool-failure` |

## Entry points

`pnpm scenario <name>` runs [the planner](planner.ts). It creates a temporary local board, posts the tasks and starts [`worker.ts`](worker.ts) twice. Each worker gets the board folder as an argument and its desk in `MEETUP_DESK`. The question, the conversation ID and the trace headers travel in the task. The planner deletes the board when it exits.

## Driving it

The [live checker](../../../tools/checker/README.md) is for maintainers of this repo. It reads the OpenRouter key from the team's 1Password and the Sentry credentials from a logged-in `sentry` CLI, as described in [live mode](../../../docs/system/checker.md#3-live-mode). If you are adapting the example, use [Run it for real](#run-it-for-real) instead.

From the repo root, with Node 24 or later and pnpm:

```sh
pnpm --dir tools/checker install --frozen-lockfile
pnpm --dir examples/multi-agent/js-board install --frozen-lockfile
pnpm --dir tools/checker run doctor multi-agent/js-board
pnpm --dir tools/checker run live multi-agent/js-board --max-cost 0.10
```

Add `--scenario delegate` or `--scenario tool-failure` to run one. Expect both scenarios to pass. `pnpm --dir tools/checker check multi-agent/js-board` without live mode stops with an error, because the example is marked live only.

What to look for in Sentry, under **Explore**, then **Traces**:

- `delegate` has one trace. Under `plan meetup` is the planner's agent span and its `execute_tool consult` span. Two worker spans, `venue` and `catering`, sit under `consult`. Each has a named agent, one model call and an `execute_tool availability` span. The planner makes two model calls, one to delegate and one to summarize.
- `tool-failure` has the same shape. Only the catering `availability` span has error status, with `error.type` set. The planner's summary reports the gap.

If a worker's spans show up in their own trace, the trace headers did not reach it. Check that the labels hold `sentry-trace` and the numbered `baggage.0` labels.

## Gaps

No required check is expected to fail. These items are recorded in the [manual instrumentation ledger](sentry-manual.yaml).

- Board has no built-in way to carry trace context (`task-context`). The labels work around it. [Draft proposal](../../../docs/system/drafts/board-task-tracing.md).
- `@sentry/node` 11.27.0 leaves the agent name empty for an AI SDK `ToolLoopAgent` (`agent-name`). The `onSpanStart` hook sets it from the process's desk.
- A failed tool has error status but no exception type (`tool-error-type`). The `onSpanEnd` hook adds it.
- The CLI span in each process and the shared conversation ID are app choices (`cli-trace`, `conversation-id`).
- The exception event is on the right trace but lacks the conversation tag. That check is advisory.

## Gotchas

- Every run is paid. The checker caps spend with `--max-cost`. A run by hand has no cap.
- Use a Sentry project where a synthetic tool error is safe to record.
- The planner starts the workers itself. Do not start `worker.ts` on its own.

## Last live run

The [live check on December 15, 2026](https://github.com/getsentry/sentry-agent-tracing-examples/actions/runs/49655196200/job/152938633351) passed both scenarios with `@sentry/node` 11.27.0. Sentry stored all 34 spans. Both workers continued the planner's trace in each scenario. The checker recorded $0.001127 in model costs.

- [delegate](https://sentry-developer-experience.sentry.io/explore/traces/trace/3ab953bd70564a99997d812f187b8857/) (17 spans)
- [tool-failure](https://sentry-developer-experience.sentry.io/explore/traces/trace/f67eb4b47a4c4dcf969b18308534880a/) (17 spans)

## Run it for real

Run this from a fresh clone with your own keys. Model calls go to OpenRouter, and the tasks stay on your machine.

```sh
cd examples/multi-agent/js-board
pnpm install --frozen-lockfile
export SENTRY_DSN=<your project DSN>
export OPENROUTER_API_KEY=<your OpenRouter key>
pnpm scenario delegate
```

[`.env.example`](.env.example) lists the same variables. `MODEL_BASE_URL` defaults to OpenRouter. The planner prints both desk replies and the summary, then exits. Open the trace in your Sentry project and compare it with [Driving it](#driving-it).
