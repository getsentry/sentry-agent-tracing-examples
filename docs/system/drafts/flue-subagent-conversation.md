# One Flue run with subagents shows as several conversations in Sentry

**Target repo:** `getsentry/sentry-javascript`
**Status:** draft (do not file without repo owner approval)
**Versions:** `@sentry/node` 11.24.0 (Flue code unchanged in 11.27.0), `@flue/runtime` 2.3.1; checked 2026-12-11

## Problem
Flue gives each delegated task (a subagent run) a new child conversation with its own id. Sentry writes that child id as `gen_ai.conversation.id` on the subagent's spans. Sentry's Conversations page groups spans by that attribute, so one pull-request review (a lead agent and two subagents, all in one trace) shows as three conversations. This is partly a product question: whether a subagent's work belongs to the conversation that started it. No existing issue found; merged PR [#26652](https://github.com/getsentry/sentry-javascript/pull/26652) is what made tool spans use Flue's conversation id.

## Steps to reproduce
Any Flue agent that calls `useSubagent()`, traced with `instrument(Sentry.createFlueInstrumentation())` (same setup as the agent-name report: a lead `review-lead` with a `correctness-reviewer` subagent). Run it once and open Explore > Conversations.
Example: https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/background/js-flue

## Expected
One conversation per run. Every span of the run, subagents included, has the lead's conversation id as `gen_ai.conversation.id`. The child id stays available under a Flue attribute (for example `flue.conversation.id`).

## Actual
The lead's `invoke_agent`, `chat` and `execute_tool` spans have the root id. Each subagent's `invoke_agent`, `chat` and `execute_tool` spans have that subagent's child id. Three conversation rows for one run.

## Cause
Flue's `task_start` observation and the subagent's execution context carry `conversationId: child.conversationId` (`executeTask` in `@flue/runtime` 2.3.1, `dist/conversation-stream-store-*.mjs`). The Sentry integration copies that onto the agent span ([flue/index.ts#L185](https://github.com/getsentry/sentry-javascript/blob/11.24.0/packages/server-utils/src/ai/flue/index.ts#L185), [#L221-L223](https://github.com/getsentry/sentry-javascript/blob/11.24.0/packages/server-utils/src/ai/flue/index.ts#L221-L223)), onto the scope used by the `chat` spans ([#L150-L154](https://github.com/getsentry/sentry-javascript/blob/11.24.0/packages/server-utils/src/ai/flue/index.ts#L150-L154)), and onto tool spans ([flue/utils.ts#L108-L117](https://github.com/getsentry/sentry-javascript/blob/11.24.0/packages/server-utils/src/ai/flue/utils.ts#L108-L117)). The integration could find the root: the subagent's agent span runs inside the parent's `execute_tool task` span. Flue's own tracing code also puts the child id on subagent spans, so following Flue's attributes alone keeps the split.

## Workaround
None.

## Who it affects
Flue 2.x apps traced with `createFlueInstrumentation()` that use subagents: every run with a delegated task. Flue 3 (in beta) moves to a different integration.
