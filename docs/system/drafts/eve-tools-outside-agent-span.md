# Group Eve model and tool calls under one turn

> **Hold** · [getsentry/sentry-javascript](https://github.com/getsentry/sentry-javascript).
> Eve runs one model step at a time. A different trace tree needs agreement with the framework.

---

A two-turn conversation produced seven agent spans and four tool spans. None of the tools had an agent ancestor. Their common parent was the workflow operation.

There is a visible effect in the Conversations reader. On 2026-12-16, the hosted API returned the correct prompts and replies for both public scenarios. The reader in Sentry [at the tested revision](https://github.com/getsentry/sentry/blob/d6c37d8266658b64ebaf7cde67edff4fdf8c1e51/static/app/views/explore/conversations/utils/conversationMessages.ts) also showed the nutrition estimator’s internal prompt as a user message in each scenario. In a local replay, changing only the parent of the nutrition tool to the preceding mealbot agent removed that extra user message. This tests the reader, not the deployed page. No stored span was changed.

If Eve exposes a turn boundary, could the integration group its tools and model calls under the same parent? Keep each model call separately timed.

<details>
<summary>Inspect the example trace</summary>

Use the [Eve example](https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/channel-bot/js-eve) with `@sentry/node` 11.24.0, `eve` 1.10.0 and `ai` 7.1.4. From the repository root with Node 24, run the synthetic two-turn conversation against emulated Slack and model endpoints. The checker starts Sentry Local. No Slack account is needed.

```sh
pnpm --dir tools/checker install --frozen-lockfile
pnpm --dir examples/channel-bot/js-eve install --frozen-lockfile
pnpm --dir examples/channel-bot/js-eve build
pnpm --dir tools/checker check examples/channel-bot/js-eve --scenario dm --mode emulated
```

Inspect `runs/examples/channel-bot/js-eve/dm/capture.ndjson`. Follow parent IDs from the four tool spans. A typical segment of the trace looks like this.

```text
http.server POST /.well-known/workflow/v1/flow
├─ invoke_agent mealbot
│  └─ generate_content anthropic/claude-sonnet-5
├─ execute_tool find_restaurants
└─ invoke_agent mealbot
   └─ generate_content anthropic/claude-sonnet-5
```

</details>
