# Sentry attributes an Eve bot’s internal prompt to the Slack user

> **Hold** · [getsentry/sentry-javascript](https://github.com/getsentry/sentry-javascript). Confirm how Eve can link a tool call to the bot that requested it.

---

We built a Slack bot with Eve to help people order lunch. When someone picks a restaurant, the bot runs a tool that [asks a second model to estimate the calories in each dish](https://github.com/getsentry/sentry-agent-tracing-examples/blob/5fc6881ada84aa6b61be9ae5eb16d93f4e9846d6/examples/channel-bot/js-eve/agent/tools/estimate_nutrition.ts#L49-L67).

In one test, the person sent two Slack messages. We loaded the saved conversation into Sentry’s [Messages panel](https://github.com/getsentry/sentry/blob/bcbcfb2eb42a14f84df401833c5f7c95cf659e7d/static/app/views/explore/conversations/components/messagesPanel.tsx#L94-L111) locally. It showed all three lines below as messages from that person.

| Who wrote it | Message excerpt |
| --- | --- |
| Person in Slack | “find me ramen near the office, no peanuts please” |
| Person in Slack | “let's go with Ramen Koda” |
| Bot to the second model | “Estimate the nutrition of each restaurant menu item below…” |

For the second model, the bot is the `user`. For someone reading the Slack transcript, `user` means the person ordering lunch. We expected to see the bot’s prompt only when we opened the tool call.

**Can Eve tell Sentry which agent called a tool when the model call that requested it has already finished?**

<details>
<summary>Why the transcript shows a third user message</summary>

We saw the same problem in two separate Slack threads. Sentry [follows the links between spans](https://github.com/getsentry/sentry/blob/bcbcfb2eb42a14f84df401833c5f7c95cf659e7d/static/app/views/explore/conversations/utils/conversationMessages.ts#L648-L670) to decide whether to show a prompt in the main transcript or inside a tool call. In both traces, the bot’s agent span ended before the tool started. The tool’s parent was the workflow, so Sentry couldn’t tell which agent called it.

We tried two changes on local copies of the traces. Both moved the bot’s prompt into the tool details and left two user messages in the transcript.

- Linking the tool to the preceding agent span put the tool under a span that had already ended.
- Giving the bot one agent span from the Slack request through the final reply covered the time spent running the tool too.

Eve exposes `turn.started` and `turn.settled`. The [Sentry integration](https://github.com/getsentry/sentry-javascript/blob/7407f206be07276aac0767834b44bc262e7c4d33/packages/node/src/eve.ts#L59-L75) sets a conversation ID when a turn starts. We haven’t verified whether a single agent span can cover the turn when [work resumes in another request](https://github.com/getsentry/sentry-javascript/blob/7407f206be07276aac0767834b44bc262e7c4d33/packages/server-utils/src/eve.ts#L41-L45).

</details>

<details>
<summary>Reproduce the span layout with a simulated Slack conversation</summary>

Use the [Eve example](https://github.com/getsentry/sentry-agent-tracing-examples/tree/5fc6881ada84aa6b61be9ae5eb16d93f4e9846d6/examples/channel-bot/js-eve) with `@sentry/node` 11.24.0, `eve` 1.10.0 and `ai` 7.1.4. From the repository root with Node 24, run the synthetic two-turn conversation against emulated Slack and model endpoints. The checker starts Sentry Local. No Slack account is needed.

```sh
pnpm --dir tools/checker install --frozen-lockfile
pnpm --dir examples/channel-bot/js-eve install --frozen-lockfile
pnpm --dir examples/channel-bot/js-eve build
pnpm --dir tools/checker check examples/channel-bot/js-eve --scenario public-channel --mode emulated
```

Inspect `runs/examples/channel-bot/js-eve/public-channel/capture.ndjson`. The bot is named `mealbot`. Its `estimate_nutrition` tool calls the second model, which the app labels `nutrition-estimator`. The tool and `mealbot` share a parent. This command checks the trace structure only. It does not open the Messages panel.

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
