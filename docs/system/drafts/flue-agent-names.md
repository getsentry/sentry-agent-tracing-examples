# Flue subagents show up under the lead agent's name, and model and tool spans have no agent name

**Target repo:** `getsentry/sentry-javascript`
**Status:** draft (do not file without repo owner approval)
**Versions:** `@sentry/node` 11.24.0 (Flue code unchanged in 11.27.0), `@flue/runtime` 2.3.1; checked 2026-12-11

## Problem
When a Flue agent hands work to a subagent (`useSubagent()`, which the model calls through Flue's `task` tool), Sentry names the subagent's `invoke_agent` span after the lead agent. Sentry's AI Agents pages group runs and token use by `gen_ai.agent.name`, so every subagent run and its tokens are counted as the lead's. Model-call (`chat`) and tool spans carry no agent name at all. No existing issue found. Open PR [#27282](https://github.com/getsentry/sentry-javascript/pull/27282) adds agent names for Flue 3, which drops this API, and leaves subagent runs unnamed there too.

## Steps to reproduce
```ts
'use agent'; // src/agents/review.ts, with an OpenRouter provider registered
import { instrument, useModel, useSubagent } from '@flue/runtime';
import * as Sentry from '@sentry/node';
Sentry.init({ dsn: process.env.SENTRY_DSN, tracesSampleRate: 1.0 });
instrument(Sentry.createFlueInstrumentation());

export function ReviewLead() {
  useModel('openrouter/x-ai/grok-4.5');
  useSubagent({
    name: 'correctness-reviewer', description: 'Reviews a diff.',
    agent: () => 'Review the diff.', model: 'openrouter/openai/gpt-5.6-luna',
  });
  return 'Delegate one task to correctness-reviewer, then summarize.';
}
ReviewLead.agentName = 'review-lead';
```
Run it with `NODE_OPTIONS='--import=@sentry/node/import' flue run src/agents/review.ts` and open the trace. (`flue run` exits without flushing, a separate bug; register an instrumentation whose `dispose()` awaits `Sentry.flush()` before Sentry's.)
Example: https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/background/js-flue

## Expected
```text
invoke_agent review-lead              gen_ai.agent.name: review-lead
├─ chat x-ai/grok-4.5                 gen_ai.agent.name: review-lead
└─ execute_tool task                  gen_ai.agent.name: review-lead
   └─ invoke_agent correctness-reviewer   gen_ai.agent.name: correctness-reviewer
      └─ chat openai/gpt-5.6-luna         gen_ai.agent.name: correctness-reviewer
```

## Actual
```text
invoke_agent review-lead              gen_ai.agent.name: review-lead
├─ chat x-ai/grok-4.5                 (no gen_ai.agent.name)
└─ execute_tool task                  (no gen_ai.agent.name)
   └─ invoke_agent review-lead        gen_ai.agent.name: review-lead
      └─ chat openai/gpt-5.6-luna     (no gen_ai.agent.name)
```

## Cause
- The agent span takes its name from `ctx.agentName`, then from `observation.agentName` ([flue/index.ts#L176-L186](https://github.com/getsentry/sentry-javascript/blob/11.24.0/packages/server-utils/src/ai/flue/index.ts#L176-L186), [#L219-L228](https://github.com/getsentry/sentry-javascript/blob/11.24.0/packages/server-utils/src/ai/flue/index.ts#L219-L228)). Inside a task these hold the top-level agent's name. Flue puts the subagent's name only on the `task_start` and `task` observations, as `agent`. Flue's own tracing code in `@flue/runtime` 2.3.1 names the subagent span from `task_start.agent`.
- Tool spans are started with no `gen_ai.agent.name` ([flue/utils.ts#L101-L113](https://github.com/getsentry/sentry-javascript/blob/11.24.0/packages/server-utils/src/ai/flue/utils.ts#L101-L113)), and the pi-ai integration that makes the `chat` spans never sets it ([ai/pi-ai](https://github.com/getsentry/sentry-javascript/tree/11.24.0/packages/server-utils/src/ai/pi-ai)).

## Workaround
None that fixes the subagent name.

## Who it affects
Flue 2.x apps traced with `createFlueInstrumentation()`: every subagent run is misnamed, and every model and tool span has no agent name.
