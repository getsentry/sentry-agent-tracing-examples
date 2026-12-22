# A Slack bot that suggests lunch

[All examples](../../../README.md#choose-an-example) · [Run locally](#driving-it) · [Try it in Slack](#run-it-for-real)

Mention the bot in Slack and type “Find me ramen for lunch.” It [checks a menu](agent/tools/find_restaurants.ts) of three fictional restaurants and suggests the shoyu ramen at Ramen Koda.

Reply in the same thread with “How many calories are in that dish?” The bot remembers which dish it suggested and [asks a second model for an estimate](agent/tools/estimate_nutrition.ts). The scripted reply is “About 620 calories per serving.”

The [agent](agent/agent.ts) uses [Eve 1.10.0](package.json). Its [instructions](agent/instructions.md) tell it when to use each tool and what to say if the dish is missing.

## Driving it

Run these commands from the repository root with Node.js 24 or later and pnpm. The checker simulates Slack and both models, so you don't need a workspace, model key or Sentry account.

```sh
pnpm --dir tools/checker install --frozen-lockfile
pnpm --dir examples/channel-bot/js-eve install --frozen-lockfile
pnpm --dir examples/channel-bot/js-eve build
pnpm --dir tools/checker check channel-bot/js-eve
```

Look for `PASS (4 scenarios)`. The checker saves what the app sent to Sentry Local under `runs/examples/channel-bot/js-eve/`. Compare `public-channel/capture.ndjson` with `dm/capture.ndjson`. Both should contain `invoke_agent nutrition-estimator`. Only the public channel should show the question the bot sent to the second model.

## How tracing works

**Slack threads.** The [Sentry integration](agent/instrumentation/sentry.ts) records each reply's model calls, tools and workflow steps in a separate trace. It uses Eve's session ID as `gen_ai.conversation.id`. The ramen request and the calorie question share that ID. A new thread gets a new ID.

**Logs and errors.** The [Slack handler](agent/channels/slack.ts) identifies the sender. The [app's hook](agent/hooks/sentry.ts) sets the Slack user ID and tags errors with the conversation ID. The [menu lookup](agent/tools/find_restaurants.ts) adds the conversation ID to its log.

**Private messages.** In production, Eve gives Sentry the prompts and replies of public channels only. Under `eve dev` it gives them for every conversation. The [calorie tool](agent/tools/estimate_nutrition.ts) calls the AI SDK directly, so it applies [the same rule](agent/lib/audience.ts) itself, in every environment. The app also disables HTTP body capture because Slack sends message text in the webhook. In a direct message (DM), the lookup still logs the sender ID and restaurant name but omits food preferences.

## Scenarios

To try one scenario after setup, run its command from the repository root.

| Scenario | What to look for | Command |
| --- | --- | --- |
| `thread` | The bot remembers the ramen after a restart. A request for tacos in a new thread starts a separate conversation. Both the lookup log and the Slack reply name Taqueria Norte. | `pnpm --dir tools/checker check channel-bot/js-eve --scenario thread` |
| `tool-failure` | Sushi is missing from the menu. The bot asks you to try another dish. The failed lookup and the error report share one trace. | `pnpm --dir tools/checker check channel-bot/js-eve --scenario tool-failure` |
| `dm` | In a private message, both models still report usage. The test email and "no peanuts" must be absent from the entire capture. | `pnpm --dir tools/checker check channel-bot/js-eve --scenario dm` |
| `public-channel` | In the public lunch channel, the calorie count must match the tool result. The log includes the food preference. | `pnpm --dir tools/checker check channel-bot/js-eve --scenario public-channel` |

## Entry points

Slack sends signed events to `POST /eve/v1/slack`. The scenarios use this route for mentions and DMs. The [Eve development channel](agent/channels/eve.ts) also accepts local terminal requests. These bypass Slack.

## Setup notes

- Rebuild after changing anything under `agent/`. The checker runs the built server. It waits for Eve to finish a turn before sending the next message because Slack can show the reply earlier.
- Leave the [scripted replies](emulate.yaml) and [scenario driver](scripts/scenario.mts) out of your app. The driver requires the Slack emulator.

## Run it for real

This posts to Slack, uses paid models and sends traces to your Sentry project. Start with a sandbox workspace and a private test channel.

1. Build the app as above. Create a Slack app from [the manifest](slack-app-manifest.yaml). Remove `event_subscriptions` during initial setup until you have a working HTTPS URL. Install the app and invite it to the test channel.
2. In `examples/channel-bot/js-eve`, export the [four settings](.env.example) in your shell. Use the bot token, signing secret, OpenRouter API key and your Sentry project's DSN. Leave `SLACK_API_BASE_URL` unset. Run `pnpm start`.
3. Route HTTPS requests for `/eve/v1/slack` to that path on the server. Restore the manifest's event subscriptions with your HTTPS URL. Confirm Slack verifies it. Reinstall if Slack requests it.
4. Mention the bot with "Find me ramen for lunch" and ask about calories in the same thread. Check that the private trace shows both model names and no prompt text. To test public recording, use synthetic messages only.
5. After the trial, remove the event subscription, stop the tunnel and stop the server.
