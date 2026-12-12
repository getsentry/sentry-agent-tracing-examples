# Flue subagent runs show up under the lead agent's name

**Target repo:** `getsentry/sentry-javascript`
**Status:** draft (do not file without repo owner approval)
**Kind:** bug
**Versions:** `@sentry/node` 11.24.0 (Flue code unchanged in 11.27.0), `@flue/runtime` and `@flue/cli` 2.3.1; checked 2026-12-11

## Problem
When a Flue agent hands work to a subagent (`useSubagent()`, which the model calls through Flue's `task` tool), Sentry names the subagent's `invoke_agent` span after the lead agent. Sentry's AI Agents pages group runs and token use by `gen_ai.agent.name`, so every subagent run and its tokens are counted as the lead's. No existing issue found. Open PR [#27282](https://github.com/getsentry/sentry-javascript/pull/27282) adds agent names to a different integration (Flue 3 on pi-durable) and doesn't touch this code.

## Steps to reproduce
```ts
'use agent'; // src/agents/review.ts, with an OpenRouter provider registered
import { instrument, useModel, useSubagent } from '@flue/runtime';
import * as Sentry from '@sentry/node';
Sentry.init({ dsn: process.env.SENTRY_DSN, tracesSampleRate: 1.0 });
// `flue run` exits without flushing (separate issue), so flush first.
instrument({
  key: Symbol.for('app.sentry-flush'),
  observe: () => {},
  interceptor: (_operation, _ctx, next) => next(),
  async dispose() { await Sentry.flush(5000); },
});
instrument(Sentry.createFlueInstrumentation());

export function ReviewLead() {
  useModel('openrouter/x-ai/grok-4.5');
  useSubagent({
    name: 'correctness-reviewer', description: 'Reviews a diff.',
    agent: () => 'You review diffs.', model: 'openrouter/openai/gpt-5.6-luna',
  });
  return 'You are the lead reviewer.';
}
ReviewLead.agentName = 'review-lead';
```
```sh
NODE_OPTIONS='--import=@sentry/node/import' flue run src/agents/review.ts \
  --message 'Delegate one task to correctness-reviewer, then summarize.'
```
Example: https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/background/js-flue

## Expected
The subagent's span is `invoke_agent correctness-reviewer` with `gen_ai.agent.name: correctness-reviewer`.

## Actual
Captured from the run above:
```text
invoke_agent review-lead                  gen_ai.agent.name: review-lead
├─ chat x-ai/grok-4.5
├─ execute_tool task
│  └─ invoke_agent review-lead            gen_ai.agent.name: review-lead
│     └─ chat openai/gpt-5.6-luna
└─ chat x-ai/grok-4.5
```

## Cause
The agent span takes its name from `ctx.agentName`, then from `observation.agentName` ([flue/index.ts#L176-L186](https://github.com/getsentry/sentry-javascript/blob/11.24.0/packages/server-utils/src/ai/flue/index.ts#L176-L186), [#L219-L228](https://github.com/getsentry/sentry-javascript/blob/11.24.0/packages/server-utils/src/ai/flue/index.ts#L219-L228)). Inside a task both hold the top-level agent's name. Flue puts the subagent's name only on the `task_start` and `task` observations, as `agent`. Flue's own OpenTelemetry tracing in `@flue/runtime` 2.3.1 names the subagent span from `task_start.agent`.

## Workaround
None that fixes the subagent name.

## Who it affects
Flue 2.x apps traced with `createFlueInstrumentation()` that use subagents: every subagent run is misnamed.

Related, smaller request: the `chat` and `execute_tool` spans carry no `gen_ai.agent.name` at all ([flue/utils.ts#L101-L113](https://github.com/getsentry/sentry-javascript/blob/11.24.0/packages/server-utils/src/ai/flue/utils.ts#L101-L113)). Adding it would let model and tool spans be filtered by agent. That is an enhancement and could be a separate issue.
