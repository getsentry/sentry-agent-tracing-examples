# Draft upstream issue: Flue subagents are named after the lead agent, and model and tool spans carry no agent name

**Target repo:** `getsentry/sentry-javascript`
**Status:** draft (do not file without repo owner approval)
**Found in:** `examples/background/js-flue` (`@sentry/node` 11.24.0, `@flue/runtime` 2.3.1)

## Summary

A Flue agent that delegates with `useSubagent()` (the model calls Flue's `task` tool) produces this tree with `instrument(Sentry.createFlueInstrumentation())`:

```text
invoke_agent review-lead              gen_ai.agent.name: review-lead
├─ chat x-ai/grok-4.5                 gen_ai.agent.name: (none)
├─ execute_tool task                  gen_ai.agent.name: (none)
│  └─ invoke_agent review-lead        gen_ai.agent.name: review-lead   ← the correctness-reviewer subagent
│     └─ chat openai/gpt-5.6-luna     gen_ai.agent.name: (none)
└─ execute_tool task
   └─ invoke_agent review-lead        ← the style-reviewer subagent
      └─ chat openai/gpt-5.6-luna
```

1. **Subagents get the lead's name.** The agent span takes its name from `ctx.agentName` and later `observation.agentName`, which inside a task session are the top-level agent's. The subagent's own name is only on the `task_start` and `task` observations (`agent`), which carry the child's `conversationId`. So the AI Agents views count every subagent run, and its tokens, as the lead.
2. **Children have no agent name.** `chat` spans (from the pi-ai integration) and `execute_tool` spans carry no `gen_ai.agent.name`; the conventions say they should carry the agent that made them.

## Expected behavior

- The agent span of a task session is named after `task_start.agent` (`invoke_agent correctness-reviewer`), falling back to the parent's name only when the task used no named subagent.
- Model-call and tool spans under an agent span carry that agent's `gen_ai.agent.name`.

Flue's own `flue add tooling sentry` blueprint restored the subagent name from `task_start` in `beforeSendSpan`.
