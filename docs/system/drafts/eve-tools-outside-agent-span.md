# Group Eve model and tool calls under one turn

> **Hold** · [getsentry/sentry-javascript](https://github.com/getsentry/sentry-javascript).
> Eve runs one model step at a time. A different trace tree needs agreement with the framework.

---

The customer sent two messages in each of [two public Slack conversations](../../../tools/checker/outcomes.md#eve-who-asked-the-question). When we replayed the hosted responses locally in Sentry’s Messages panel, it showed the bot’s instruction to the nutrition estimator as a third customer message in each conversation.

Eve starts a separate agent span for each model step. The step that requests a tool has already ended when the tool starts. Both have the same workflow parent. Following the estimator’s parents therefore reaches the tool and then the workflow, with no mealbot agent in between.

Changing only the tool’s parent to the preceding agent step also brought the count back to two customer messages in each replay. That step had already ended before the tool started in both traces. A parent covering the whole turn would account for the time spent running tools.

Eve exposes `turn.started` and `turn.settled`. Its public instrumentation API accepts event handlers. The [Sentry provider](https://github.com/getsentry/sentry-javascript/blob/7407f206be07276aac0767834b44bc262e7c4d33/packages/node/src/eve.ts#L59-L75) uses them to set a conversation ID. How can a provider also make the turn the active parent during tool execution, including [after the workflow resumes in a new request](https://github.com/getsentry/sentry-javascript/blob/7407f206be07276aac0767834b44bc262e7c4d33/packages/server-utils/src/eve.ts#L41-L45)?

<details>
<summary>Inspect the public conversation trace locally</summary>

Use the [Eve example](https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/channel-bot/js-eve) with `@sentry/node` 11.24.0, `eve` 1.10.0 and `ai` 7.1.4. From the repository root with Node 24, run the synthetic two-turn conversation against emulated Slack and model endpoints. The checker starts Sentry Local. No Slack account is needed.

```sh
pnpm --dir tools/checker install --frozen-lockfile
pnpm --dir examples/channel-bot/js-eve install --frozen-lockfile
pnpm --dir examples/channel-bot/js-eve build
pnpm --dir tools/checker check examples/channel-bot/js-eve --scenario public-channel --mode emulated
```

Inspect `runs/examples/channel-bot/js-eve/public-channel/capture.ndjson`. Follow parent IDs from the nutrition estimator. A typical segment of the trace looks like this.

```text
http.server POST /.well-known/workflow/v1/flow
├─ invoke_agent mealbot
│  └─ generate_content anthropic/claude-sonnet-5
├─ execute_tool estimate_nutrition
│  └─ invoke_agent nutrition-estimator
│     └─ generate_content openai/gpt-5.6-luna
└─ invoke_agent mealbot
   └─ generate_content anthropic/claude-sonnet-5
```

</details>
