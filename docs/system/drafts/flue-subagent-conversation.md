# Draft upstream issue: A Flue run with subagents splits into one conversation per subagent

**Target repo:** `getsentry/sentry-javascript`
**Status:** draft (do not file without repo owner approval)
**Related PRD decision:** P2, do subagents share the orchestrator's conversation (provisional answer: yes)
**Found in:** `examples/background/js-flue` (`@sentry/node` 11.24.0, `@flue/runtime` 2.3.1)

## Summary

Flue opens a child conversation for each delegated task, with its own id. `createFlueInstrumentation()` writes that child id as `gen_ai.conversation.id` on the subagent's `invoke_agent`, `chat` and tool spans. Explore > Conversations groups by that attribute, so one PR review (a lead and two subagents, all in one trace) shows as three conversations, and the subagents' rows have no user message from the job.

## Workaround required today

None in the example; the gap is left visible. Flue's `flue add tooling sentry` blueprint rewrote it in `beforeSendSpan`: the first conversation id seen for a submission becomes `gen_ai.conversation.id` on every span of it, and the child id moves to `flue.conversation.id`.

## Expected behavior

Spans of a task session carry the root conversation's id as `gen_ai.conversation.id` (the integration already sees the task's parent: the subagent's agent span runs inside the parent's `execute_tool task` span), with the child id kept under a Flue attribute.
