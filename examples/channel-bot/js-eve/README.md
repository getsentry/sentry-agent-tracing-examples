# Trace a Slack thread with Eve

[All examples](../../../README.md#choose-an-example) · [How tracing works](#how-tracing-works) · [Known gaps](#gaps)

## What it is

Mealbot is a Slack bot built with [Eve](https://github.com/vercel/eve), Vercel's framework for AI agents. This example uses [Eve 1.10.0](package.json).

Ask Mealbot "Where can I get ramen?" It checks three fictional lunch spots and suggests Ramen Koda. Ask "How many calories are in that dish?" in the same thread. This time the bot calls a second model to estimate the calories.

That second model receives a question the bot wrote. In the trace you can see who asked what. Try the same exchange in a direct message (DM) to see how to keep the text private while still measuring both calls.

[Run it locally](#driving-it) with Node.js 24 or later and pnpm. No Slack workspace, model key or Sentry account required.

### How tracing works

1. [Connect Eve to Sentry](agent/instrumentation/sentry.ts). Eve starts a session for each Slack thread. Sentry's integration uses the session ID to group the traces of separate replies into one conversation. It records Eve's model calls, tools and workflow steps.
2. [Choose what to record](agent/lib/audience.ts). We record prompts and replies only in public channels. We disable HTTP body capture everywhere because Slack delivers the message text in a webhook. Review that public-channel choice before copying the example.
3. [Apply the same choice inside the tool](agent/tools/estimate_nutrition.ts). The tool calls the AI SDK directly. Eve's privacy setting only covers the calls Eve makes. The tool sets its own recording options and names the call `nutrition-estimator`.
4. [Identify the sender](agent/channels/slack.ts). The [Sentry hook](agent/hooks/sentry.ts) sets the Slack user ID and tags errors with the conversation ID. The [menu lookup](agent/tools/find_restaurants.ts) adds that ID to its log. A DM still records the sender ID and restaurant name. Only a public log includes food preferences.

The [agent instructions](agent/instructions.md) and [two tools](agent/tools/) make up the lunch demo. Leave the [scripted replies](emulate.yaml) and [scenario driver](scripts/scenario.mts) out of your app.

## Scenarios

After [setup](#driving-it), run any one of these commands from the repository root.

| Scenario | What to look for | Command |
| --- | --- | --- |
| `thread` | The checker restarts the bot after the ramen question. The calorie question stays in that conversation. A fresh thread starts a second conversation. Both the lookup log and the Slack reply must show Taqueria Norte for tacos. | `pnpm --dir tools/checker check channel-bot/js-eve --scenario thread` |
| `tool-failure` | The bot looks for sushi, which is missing from the menu. The failed lookup and the error report share one trace. | `pnpm --dir tools/checker check channel-bot/js-eve --scenario tool-failure` |
| `dm` | In a private message, both models still report usage. The test email and "no peanuts" must be absent from the entire capture. | `pnpm --dir tools/checker check channel-bot/js-eve --scenario dm` |
| `public-channel` | In the public lunch channel, the calorie count must match the tool result. The log includes the food preference. | `pnpm --dir tools/checker check channel-bot/js-eve --scenario public-channel` |

## Entry points

Slack sends signed events to `POST /eve/v1/slack`. The scenarios use this route for mentions and DMs. The [Eve development channel](agent/channels/eve.ts) also accepts local terminal requests. These bypass Slack.

## Driving it

Run from the repository root. The checker starts the built bot, simulates Slack and both models, and captures the SDK output in Sentry Local.

```sh
pnpm --dir tools/checker install --frozen-lockfile
pnpm --dir examples/channel-bot/js-eve install --frozen-lockfile
pnpm --dir examples/channel-bot/js-eve build
pnpm --dir tools/checker check channel-bot/js-eve
```

Look for `PASS (4 scenarios)`. Compare `dm/capture.ndjson` with `public-channel/capture.ndjson` under `runs/examples/channel-bot/js-eve/`. Search for `invoke_agent nutrition-estimator` in both. Only the public copy should contain the bot's question to the second model. The scripted reply estimates 620 calories.

## Gaps

- Eve finishes a model step before it runs a tool. In the trace, `execute_tool estimate_nutrition` appears next to the step that requested it. [This can make the bot's prompt look like an extra Slack message](../../../tools/checker/outcomes.md#eve-who-asked-the-question) (`tools-outside-agent`).
- Look for `mealbot` and `nutrition-estimator` under `gen_ai.function_id`. The SDK omits `gen_ai.agent.name` on agent and child spans (`no-agent-name`).
- The failed tool has an error status but lacks `error.type` (`no-tool-error-type`). Use the trace ID to [find related logs](../../../tools/checker/outcomes.md#logs-how-do-i-find-them).

[The instrumentation notes](sentry-manual.yaml) explain each setting and workaround. [The scenario list](example.yaml) specifies which failures the checker accepts.

## Gotchas

- Rebuild after changing anything under `agent/`. The checker runs the built server. It waits for Eve to finish a turn before sending the next message because Slack can show the reply earlier.
- The [original DoorDash workshop](https://github.com/getsentry/sentry-agent-tracing-examples/tree/496d6e65fd3e199093eb264d0c5102fcfd519d2f/examples/channel-bot/js-eve) included buttons, carts, checkout and a script that could post to real Slack. This example only suggests lunch. Its scenario driver requires the Slack emulator.

## Last live run

The two-tool version passed all four local scenarios. The earlier hosted results below cover the ordering bot.

<details>
<summary>December 15, 2026. Earlier workshop version and Slack install check</summary>

[The earlier version](https://github.com/getsentry/sentry-agent-tracing-examples/commit/71838200f45bd1940ae7a6ecc4eef3f7571194d8) passed all four scenarios with simulated Slack, real models and `@sentry/node` 11.24.0. Sentry stored all 292 spans across eight AI traces. Project access is required to open these traces.

| Scenario | AI traces in turn order | Conversations | OpenRouter cost |
| --- | --- | ---: | ---: |
| `thread` | [08d1e362](https://sentry-developer-experience.sentry.io/explore/traces/trace/08d1e362f5184e9194dfe5155e0cf536/), [64df89e6](https://sentry-developer-experience.sentry.io/explore/traces/trace/64df89e6a6cc43e890d52682aa23780c/), [c2abdaaf](https://sentry-developer-experience.sentry.io/explore/traces/trace/c2abdaafd5494fb9a39162668ea9131b/) | 2 | $0.2503 |
| `tool-failure` | [4ca3349e](https://sentry-developer-experience.sentry.io/explore/traces/trace/4ca3349e3d7c498cb22f59ffd4e4fd82/) | 1 | $0.0345 |
| `dm` | [d954e8bd](https://sentry-developer-experience.sentry.io/explore/traces/trace/d954e8bd776c437ca981e9df338da548/), [9ae88f7d](https://sentry-developer-experience.sentry.io/explore/traces/trace/9ae88f7d89834ee4876084dbe50cb150/) | 1 | $0.2056 |
| `public-channel` | [260e228e](https://sentry-developer-experience.sentry.io/explore/traces/trace/260e228e80ab44149b3db6afac00b0da/), [cb8a4df6](https://sentry-developer-experience.sentry.io/explore/traces/trace/cb8a4df68b394bd69cc3e0be30881555/) | 1 | $0.2268 |

On the same day, a separate [Slack sandbox check](https://sentry-developer-experience.sentry.io/explore/traces/trace/04e3097b77db4b509e8def7c4a6cf2eb/) verified signed delivery and a reply in a private channel with the earlier manifest. All three model spans kept usage and omitted message text.

</details>

<details>
<summary>Run a paid check with hosted Sentry and simulated Slack</summary>

From the repository root, with the team's [live access](../../../docs/system/checker.md#3-live-mode), run

```sh
pnpm --dir tools/checker live channel-bot/js-eve --max-cost 1.00
```

Leave `SENTRY_DSN` unset. The checker selects [channel-bot-js-eve](https://sentry-developer-experience.sentry.io/explore/traces/?project=4512607044304896) and refuses the workshop project, which sends spend alerts. Open the printed trace links and compare the two public turns in **Explore** under **Conversations**.

</details>

## Run it for real

This posts to Slack, uses paid models and sends traces to your Sentry project. Start with a sandbox workspace and a private test channel.

1. Build the app as above. Create a Slack app from [the manifest](slack-app-manifest.yaml). Remove `event_subscriptions` during initial setup until you have a working HTTPS URL. Install the app and invite it to the test channel.
2. In `examples/channel-bot/js-eve`, export the [four settings](.env.example) in your shell. Use the bot token, signing secret, OpenRouter API key and your Sentry project's DSN. Leave `SLACK_API_BASE_URL` unset. Run `pnpm start`.
3. Route HTTPS requests for `/eve/v1/slack` to that path on the server. Restore the manifest's event subscriptions with your HTTPS URL. Confirm Slack verifies it. Reinstall if Slack requests it.
4. Mention the bot with "Find me ramen for lunch" and ask about calories in the same thread. Check that the private trace shows both model names and no prompt text. To test public recording, use synthetic messages only.
5. After the trial, remove the event subscription, stop the tunnel and stop the server.
