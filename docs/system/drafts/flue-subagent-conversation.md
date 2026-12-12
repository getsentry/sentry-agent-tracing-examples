# Should Sentry group a run's subagent conversations with the conversation that started them?

**Target repo:** none (question for Sentry's product team about the Conversations page)
**Status:** product question, not an SDK issue; do not file
**Kind:** product question
**Versions:** `@sentry/node` 11.24.0, `@flue/runtime` and `@flue/cli` 2.3.1; checked 2026-12-11

## Problem
One Flue run that delegates work to subagents shows as several rows on Sentry's Conversations page: one for the lead agent and one per subagent task. A user reading one pull-request review (a lead and two reviewers, all in one trace) sees three conversations and has to open the trace to see they belong together.

This works as designed. Flue gives each delegated task its own child conversation with its own id, and the SDK deliberately keeps Flue's ids: it even sets Flue's id on tool spans over an id the app set with `Sentry.setConversationId()` ([flue/utils.ts#L114-L117](https://github.com/getsentry/sentry-javascript/blob/11.24.0/packages/server-utils/src/ai/flue/utils.ts#L114-L117), from merged PR [#26652](https://github.com/getsentry/sentry-javascript/pull/26652)).

## Steps to reproduce
Any Flue agent that calls `useSubagent()`, traced with `createFlueInstrumentation()`, run once with `flue run <agent file> --message '<a message that makes it delegate>'`. Open Explore > Conversations.
Example: https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/background/js-flue

## Expected
Open question: should related conversations (a parent and the child conversations it spawned in the same trace) appear together, for example as one row with nested children, or with a link from the child to its parent?

## Actual
In a test run, the lead's spans had `gen_ai.conversation.id: conv_…4SX4` and the subagent's spans had `conv_…VT07`: two rows, nothing linking them except the shared trace.

## Cause
No parent conversation id is recorded today, so the page has nothing to group by. The parent is known at run time: the subagent's `invoke_agent` span runs inside the parent's `execute_tool task` span.

## Workaround
Open the trace from either row to see the whole run.

## Who it affects
Any agent framework with subagents that get their own conversation (Flue today), on every run that delegates.
