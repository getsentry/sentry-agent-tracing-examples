# Plan a meetup with Vercel Board

## What it is

An event planner asks a venue desk and a catering desk whether they can host 40 guests. These are three AI SDK agents in separate Node processes. The two desks claim tasks on the same temporary [Vercel Board](https://www.npmjs.com/package/@vercel/board) and return their answers to the planner.

### How tracing works

- **Automatic** — Sentry’s Vercel AI integration traces the planner, venue desk and catering desk inside their respective Node processes.
- **App code** — The [planner](planner.ts) passes the conversation ID and [trace headers in Board labels](trace-labels.ts). Each [worker](worker.ts) continues the trace. [Span hooks](instrument.mjs) add the agent’s role and the exception type for failed lookups.
- **Delivery** — Each process flushes its own Node SDK before exit. This live-only example uses a local board and forwards the trace to hosted Sentry.

## Scenarios

| Scenario | Command from this folder | What to expect |
| --- | --- | --- |
| Both desks answer | `pnpm scenario delegate` | The venue has 60 seats. Catering can serve 45. Two completed tasks and one summary. |
| The catering catalog is offline | `pnpm scenario tool-failure` | The venue task completes. The catering lookup throws, the worker marks its task failed and the planner reports the gap. |

## Entry points

[The planner](planner.ts) creates a local SQLite board and runs the two [workers](worker.ts). They receive the board directory and their role. The question, conversation ID and trace headers travel through the task. All three processes load [Sentry](instrument.mjs) before the AI SDK.

## Driving it

From the repo root, use Node 24 or newer and pnpm. The [live checker](../../../tools/checker/README.md) needs access to OpenRouter and the Sentry project `multi-agent-js-board`. It fetches the credentials [as described here](../../../docs/system/checker.md#3-live-mode).

```sh
pnpm --dir tools/checker install --frozen-lockfile
pnpm --dir examples/multi-agent/js-board install --frozen-lockfile
pnpm --dir tools/checker run doctor multi-agent/js-board
pnpm --dir tools/checker run live multi-agent/js-board --max-cost 0.10
```

Expect two passing scenarios. In Sentry, open **Explore → Traces** and follow `plan meetup` → `invoke_agent` → `execute_tool consult`. Both worker CLI spans should sit under that call, with a named agent, a model call and an availability tool each. The planner uses two model calls, one to delegate and one to summarize. The failed scenario shows an error on the catering tool only.

## Gaps

Board does not carry trace context for us. We copy `sentry-trace` and `baggage` into task labels and continue the trace on claim. Board limits each label to 256 characters, so the planner splits baggage across numbered labels and the worker joins them. The SDK hooks add agent names and the failed tool's exception type. See the [manual instrumentation ledger](sentry-manual.yaml). No required check is expected to fail. The exception appears on the right trace, but its event lacks the conversation tag. That check is advisory.

## Gotchas

This is a live-only example. It exercises the Board SDK's local backend and the real model. It needs no Vercel project or hosted board. The planner deletes the temporary board on exit. Labels are visible to readers of a board, so keep credentials and private data out of them.

## Last live run

The [live check on December 15, 2026](https://github.com/getsentry/sentry-agent-tracing-examples/actions/runs/49655196200/job/152938633351) passed both scenarios with `@sentry/node` 11.27.0. Sentry stored all 34 spans. Both workers continued the planner's trace in each scenario. The checker recorded $0.001127 in model costs.

- [delegate](https://sentry-developer-experience.sentry.io/explore/traces/trace/3ab953bd70564a99997d812f187b8857/) (17 spans)
- [tool-failure](https://sentry-developer-experience.sentry.io/explore/traces/trace/f67eb4b47a4c4dcf969b18308534880a/) (17 spans)

## Run it for real

In this folder, export the variables in [the environment template](.env.example) and run either scenario above. Use a project DSN where the synthetic tool error is safe to record. Model calls go to OpenRouter, and the tasks stay on your machine.
