# `channel-bot/js-eve` — Mealbot, a DoorDash ordering bot in Slack

Migrated from [`slack-agent-eve/`](../../../slack-agent-eve/).

## What it is

A Slack bot built with [eve](https://eve.dev) 1.10.0 (`channel-bot` row, `js` column, `@sentry/node` 11.23.0, `ai` 7.1.4, `@openrouter/ai-sdk-provider` 3.1.0). A person mentions `@mealbot` in a channel or DMs it ("find me ramen for dinner"); it searches DoorDash through `dd-cli`, shows menus, adds a pick to a personal or group cart inside a budget, and ends at a checkout link. It never submits an order. eve keeps one durable session per Slack thread, and that session id is the Sentry conversation id. The cell also shows [privacy pattern 3](../../../docs/system/privacy.md), per-channel audience: prompts and replies are recorded in public channels, not in DMs.

## Scenarios

Each scenario starts the built app (what `eve start` runs, from a temporary working directory so it gets its own durable store), posts as a person through the Slack Web API, and waits for Mealbot's reply in the thread: its first message after the person's that is not a card with Pick buttons. Slack delivers its signed event to the app, as it would in production. `dd-cli` answers from fixtures (`DD_CLI_FIXTURES=1`), so no DoorDash account is needed.

- **`thread`** (`pnpm scenario thread`, 3 turns): in `#lunch`, thread A message 1 ("find me ramen for dinner" → `find_restaurants`, `present_restaurant_options` posts the restaurant card). The server is then stopped and a fresh one started, and thread A message 2 lands on it: "order one Regular Shoyu Ramen from Ramen Koda, no extras, and send me the checkout link" → `get_menu`, `add_to_cart`, `preview_order`, `get_checkout_link`, the app's main flow. Then thread B message 1 ("find me tacos for lunch" → `find_restaurants`). Proves thread A's two turns share a conversation id across processes and thread B gets its own. The script also fails unless the link Mealbot posted is the one `get_checkout_link` returned, and the total it quoted and logged in `meal.checkout.offered` is the one `preview_order` priced.
- **`tool-failure`** (`pnpm scenario tool-failure`, 1 turn): the DoorDash account has no saved delivery address yet (`DD_CLI_FIXTURES=no-address`), so `find_restaurants`, which every food request starts with, throws "No saved DoorDash delivery address" as it does for a new account. A real model reaches it the same way.
- **`dm`** (`pnpm scenario dm`, 2 turns): a DM, "find me ramen near the office, no peanuts please, my email is jane.doe@example.com" (`find_restaurants`, then the restaurant card, whose log would carry the craving), and in the same thread the pick, "let's go with Ramen Koda" (`get_menu`, then `estimate_nutrition`, its own model call, given the "no peanuts" hint). Content must be off everywhere: AI spans keep model, tokens and timing, and neither seeded value (`jane.doe@example.com`, `no peanuts`) appears in the capture. The script fails unless the nested `invoke_agent nutrition-estimator` span and the `meal.restaurant.presented` log were sent.
- **`public-channel`** (`pnpm scenario public-channel`, 2 turns): the same two messages as mentions in `#lunch`, minus the email. The script fails unless the nested `invoke_agent nutrition-estimator` span carries its prompt and reply and the log carries `meal.craving`.

The scenario-level assertions read the capture the checker writes as items arrive (`CHECKER_CAPTURE_FILE`); run by hand without the checker, they are skipped with a warning.

## Entry points

- `POST /eve/v1/slack`: Slack Events API (`app_mention`, `message.channels`, `message.groups`, `message.im`) and interactivity (the Pick buttons on the cards). Every scenario drives this route, with mentions in a public channel and a DM. Pick buttons and group-order links (a `drd.sh/cart/…` link posted without a mention, handled in `onMessage`) are not driven by a scenario.
- eve's own HTTP channel (`agent/channels/eve.ts`), used by `eve dev`'s TUI and `eve invoke`. Not driven by a scenario.

## Driving it

1. Install and build, with Node.js 24 or later. No credentials are needed to build:
   ```bash
   pnpm --dir tools/checker install
   pnpm --dir examples/channel-bot/js-eve install
   pnpm --dir examples/channel-bot/js-eve build
   ```
2. Run offline against emulate (model and Slack) through the checker:
   ```bash
   pnpm --dir tools/checker check examples/channel-bot/js-eve --mode emulated
   ```
   The checker seeds `@emulators/slack` from the `slack:` block of [`emulate.yaml`](emulate.yaml) (workspace, `#lunch`, user `jane`, the Mealbot app, its bot token and signing secret) and sets `SLACK_API_BASE_URL` and `MODEL_BASE_URL`. The scenario script registers the app's `/eve/v1/slack` URL as the emulator's event subscription each time it starts the server.

What the capture holds for each turn (`runs/examples/channel-bot/js-eve/<scenario>/capture.ndjson`):

```text
http.server POST /eve/v1/slack                       Slack's event callback
└─ http.server POST /.well-known/workflow/v1/flow    eve's durable step
   ├─ invoke_agent mealbot                           one per model call
   │  └─ generate_content anthropic/claude-sonnet-5
   ├─ execute_tool find_restaurants                  a sibling, not a child (gap below)
   ├─ invoke_agent mealbot
   │  └─ generate_content anthropic/claude-sonnet-5
   └─ http.client POST /api/chat.postMessage         the reply in the thread
```

- Every AI span carries `gen_ai.conversation.id` (eve's session id, `wrun_…`) and `user.id` (the Slack user). Each Slack message also produces a few short `http.server` traces with no AI spans: the `message` event that arrives next to `app_mention`, and the bot's own reply echoed back.
- `thread`: 3 AI traces; turns 1 and 2 share one conversation id, turn 3 has another.
- `thread`: turn 2 also has `meal.pick.added` and `meal.checkout.offered` logs.
- `tool-failure`: `execute_tool find_restaurants` has error status, and one error event ("No saved DoorDash delivery address …") sits in the same trace, tagged with the conversation id.
- `dm`: AI spans with model and tokens, the nested `invoke_agent nutrition-estimator` included, and no `gen_ai.input.messages`, `gen_ai.output.messages` or `gen_ai.system_instructions`; the tool spans' `gen_ai.tool.call.result` is the empty `"{}"` the SDK leaves after `ai` strips it, which the checker counts as no content; no request body on the `http.server` span; `meal.restaurant.presented` logs without `meal.craving`; neither seeded value anywhere.
- `public-channel`: the same spans with their content, and `meal.craving` on the logs.
- In Sentry (project `slack-agent-eve` in `sentry-developer-experience`): **Insights → AI Agents**, and **Explore → Conversations**, where each Slack thread is one row with the Slack user in the User column.

## Gaps

| Check | Ledger entry | What happens | Draft |
| --- | --- | --- | --- |
| `agents-named`, `agent-name-on-children` | `no-agent-name` (visible) | eve's agent name reaches spans only as `gen_ai.function_id: "mealbot"` and the span name; `gen_ai.agent.name` stays empty. Same gap as `chat/js-ai-sdk`. | [`ai-sdk-agent-name.md`](../../../docs/system/drafts/ai-sdk-agent-name.md) |
| `tools-under-agent` | `tools-outside-agent` (visible) | eve runs one `streamText` per model step and executes tools between steps, so each turn has one `invoke_agent` per model call and the `execute_tool` spans have no agent parent. | [`eve-tools-outside-agent-span.md`](../../../docs/system/drafts/eve-tools-outside-agent-span.md) |
| `failed-tool-is-error` | `no-tool-error-type` (visible, `missing: error.type`) | The failed `execute_tool` span has error status but no `error.type`. Same gap as `chat/js-ai-sdk`. Only a missing `error.type` is expected; a tool span without error status still fails. | [`vercel-ai-tool-error-type.md`](../../../docs/system/drafts/vercel-ai-tool-error-type.md) |

Worked around, in [`sentry-manual.yaml`](sentry-manual.yaml):

- **Channel privacy.** With Eve 1.10 the Sentry integration requests content even in DMs. [Our audience policy](agent/instrumentation/sentry.ts) allows content only for public channels. HTTP request bodies are disabled separately.
- **`no-request-bodies`:** `@sentry/node` 11.23.0 records incoming request bodies, and Slack's event body carries the DM text. `dataCollection: { httpBodies: [] }` turns bodies off everywhere.
- **`nested-call-audience`** (app choice): eve applies its trace policy only to its own model calls, so `estimate_nutrition`'s own `generateText` sets `recordInputs`/`recordOutputs` from the conversation's audience, through the same `recordsContent()` in `agent/lib/audience.ts` as the trace policy. The restaurant card's log adds `meal.craving`, the person's own words, only in public conversations.
- **`conversation-on-errors`, `conversation-on-logs`:** the conversation id stamps only `gen_ai` spans, so `agent/hooks/sentry.ts` copies it onto the scope as a tag and the `meal.*` logs pass it explicitly ([`conversation-id-on-errors-and-logs.md`](../../../docs/system/drafts/conversation-id-on-errors-and-logs.md)).

Removed in the migration, because `@sentry/node` 11.23.0 no longer needs them: the extra `vercelAIIntegration({ recordInputs, recordOutputs })` (`eveIntegration()` now keeps eve's per-call flags from hiding content), the custom `flush` (every scenario stops the server with SIGTERM as soon as Mealbot's reply is in the thread, with no wait, and the capture still holds every AI span; `thread` does that mid-scenario too), `traceLifecycle: "stream"` (the v11 default), and the `environment` and `dataCollection` tuning. A one-shot `eve invoke` run was not re-checked.

## Gotchas

- Run `pnpm build` before `pnpm scenario <name>`; the script starts `.output/server/index.mjs`.
- No custom Sentry flush is needed because eve's server flushes on SIGTERM as part of its graceful shutdown. It skips that shutdown when `CI` or `TEST` is set, and then the spans of the last turn before a stop are lost. The script removes both variables from the server's environment.
- eve 1.10's built server keeps its durable store in `<working directory>/.eve/.workflow-data` and has no option to move it (`WORKFLOW_LOCAL_DATA_DIR` is ignored, `EVE_DEV_STATE_DIR` applies only to `eve dev`). So the script runs the server the way `eve start` does, but from a temporary directory it deletes afterwards; both server starts in `thread` share it. Your own `.eve` store is never touched. Unlike `eve start`, this does not load `.env` files: export the variables instead.
- `@emulators/slack` has no `assistant.threads.setStatus`, so eve's "Thinking…" status calls get a 404 in emulated mode. eve carries on.
- With a real user token, Slack needs a public URL for the webhook: locally a tunnel, and `EVE_PORT` set to the port it forwards. The bot relay needs neither (see "Run it for real").
- A live order turn has to name the size ("one Regular Shoyu Ramen … no extras"): the fixture ramen has a required size, and a real model otherwise stops to ask for it.
- The app needs `channels:read` and `groups:read` (in the manifest): an `app_mention` event has no `channel_type`, so eve looks the channel up, and a failed lookup counts as private, which records no content in public channels either.
- When `SLACK_API_BASE_URL` is set (the checker's emulator), the script always uses the tokens and `#lunch` seeded in `emulate.yaml` and ignores exported real Slack variables, `SLACK_CHANNEL_ID` and `SLACK_CHANNEL_NAME` included.
- The emulated nutrition call is matched on its prompt, not its model, so a `NUTRITION_MODEL` override still finds its rule.
- Node.js 24 or later.

## Last live run

- **Date:** 2026-12-10, the first run with Slack on emulate (earlier live runs, 2026-12-09 on 11.23.0 and 2026-12-10 on 11.24.0, used real Slack through the bot relay below)
- **SDK:** `@sentry/node` 11.24.0, eve 1.10.0, `ai` 7.1.4; model `anthropic/claude-sonnet-5`, nutrition model `openai/gpt-5.6-luna`, both through OpenRouter
- **Result:** `PASS` (4 scenarios). `live-sentry-readback` passed in every scenario: Sentry stored every captured span of each AI trace, every model call with its model, tokens and cost, every conversation id, and the `tool-failure` error event on its trace.
- **Cost:** $0.652 on OpenRouter (`thread` $0.251, `tool-failure` $0.034, `dm` $0.182, `public-channel` $0.185)
- **Where:** Slack was the checker's emulator, seeded from `emulate.yaml`; nothing was posted to a real workspace. Sentry project `sentry-developer-experience/slack-agent-eve`. DoorDash came from fixtures (`DD_CLI_FIXTURES`).
- **Run by:** the cell's author. No one else has run it from this README yet.
- **Command:** `OPENROUTER_API_KEY=... SENTRY_DSN=<slack-agent-eve DSN> SENTRY_AUTH_TOKEN=... pnpm --dir tools/checker check examples/channel-bot/js-eve --mode live`
- **Traces** (AI traces only, in turn order):
  - `thread`: [16e17e4c](https://sentry-developer-experience.sentry.io/explore/traces/trace/16e17e4c22854f85b3fa9e2d912afb15/) and [98842184](https://sentry-developer-experience.sentry.io/explore/traces/trace/9884218420b34ea9ac3f2cee91487074/) (thread A, conversation `wrun_01M9G9P0C5N241C4HYMV2PBP6Y`, the second turn on a restarted server), [6ee57b83](https://sentry-developer-experience.sentry.io/explore/traces/trace/6ee57b83249f48b6a7b56eb0d52aa84d/) (thread B, conversation `wrun_01M9G9PNZ83X78KY5WEQR0VPX2`)
  - `tool-failure`: [d3294b0c](https://sentry-developer-experience.sentry.io/explore/traces/trace/d3294b0c72c043b6a7a2acdde63f9bd7/); conversation `wrun_01M9G9SKSJJND1AGAC0HXFAN0F`
  - `dm`: [e40664cf](https://sentry-developer-experience.sentry.io/explore/traces/trace/e40664cf408e47d1bdab45d6b2ccabb7/), [96988dcd](https://sentry-developer-experience.sentry.io/explore/traces/trace/96988dcd4df64a49b1eee95bfce65d9d/); conversation `wrun_01M9G9VVXBF941Q3FBVFPFVWRE`, no prompts or replies recorded
  - `public-channel`: [99e7bc83](https://sentry-developer-experience.sentry.io/explore/traces/trace/99e7bc836f084647929f9b872b96a1bf/), [b286cee6](https://sentry-developer-experience.sentry.io/explore/traces/trace/b286cee6364d401e8c86d826aac9c94e/); conversation `wrun_01M9GA0Z1W1MN9ADAMZKZJ3QCF`

### Running it live

Run `pnpm --dir tools/checker live examples/channel-bot/js-eve`. It fetches the model key and the Sentry credentials itself ([from where](../../../docs/system/checker.md#3-live-mode)). Slack stays on the checker's emulator, as in emulated runs, so no Slack credentials are read and nothing is posted to Slack.

The spend cap is $1; a full run cost $0.65. Record the run here.

## Slack installation status

The automated checks use simulated Slack, including the signed event callbacks. They do not verify a real Slack installation. The earlier bot relay tested posting with an existing bot. A separate sandbox install of [the manifest](slack-app-manifest.yaml) has not been verified.

## Run it for real

For a demo or a workshop, in a real Slack workspace. The checker is not involved: run a scenario from this folder with `pnpm scenario <name>`, then open its traces in Sentry. It needs the bot invited to a public channel and these in the environment:

- `OPENROUTER_API_KEY`
- `SENTRY_DSN`: the `slack-agent-eve` project's DSN, `sentry dsn list sentry-developer-experience/slack-agent-eve --json | jq -r '.data[0].dsn'`
- `SLACK_BOT_TOKEN`: the bot token (`xoxb-…`). The bot needs `chat:write`, `channels:read`, `channels:history`, `im:write`, `im:history` and `assistant:write`; with `users:read` too, the User column gets display names, and without it each turn also sends one `users.info failed: missing_scope` error event.
- `SLACK_CHANNEL_ID`: the public channel (or `SLACK_CHANNEL_NAME`)

**Bot relay.** No user token and no public URL. Add `SLACK_ACTING_USER_ID`, the Slack user the bot speaks for and DMs. Leave `SLACK_USER_TOKEN` and `SLACK_SIGNING_SECRET` unset: the script picks its own signing secret, gives it to eve, posts each message as the bot with the `🧪 scenario, as <@user>` label, and sends eve the signed `app_mention` (channel, no `channel_type`) or `message.im` (DM) event with that message's real `ts`. It proves everything after Slack's delivery; it does not prove Slack can reach your deployment. The person you name gets the DM.

**Real user token.** Proves Slack's event delivery as well:

1. Create the app from [`slack-app-manifest.yaml`](slack-app-manifest.yaml) ("From a manifest" at api.slack.com/apps), install it, and set both request URLs (Event Subscriptions and Interactivity) to `https://<tunnel-host>/eve/v1/slack`.
2. Run a tunnel to a fixed port, for example `cloudflared tunnel --url http://localhost:3000`, and set `EVE_PORT=3000`.
3. Add `SLACK_SIGNING_SECRET` (Basic Information → App Credentials) and `SLACK_USER_TOKEN`, a user token (`xoxp-…` with `chat:write`, `channels:read`, `channels:history`, `im:write`, `im:history`) for the person the scenarios post as.

Then `pnpm scenario thread` (or `tool-failure`, `dm`, `public-channel`). A full set of scenarios cost about $0.70 on OpenRouter.

**What the last real-Slack run showed** (2026-12-10, bot relay, the `acmeshop` bot in the Sentry Sandbox workspace): eve built each follow-up turn's model input from its own durable session and the event's text. Its one `conversations.replies` call per follow-up added nothing to the model input; the likely reason is that everything in the thread is bot-authored, which eve reads as its own replies. In `thread` and `public-channel`, where content is recorded, the relay label appears nowhere in the capture, so no relayed message reached the model as an assistant turn or as extra context. A relayed message that was *not* also delivered as an event would therefore be invisible to eve, unlike a real person's.

## App notes

- **Architecture.** eve builds the agent from the filesystem: `agent/instructions.md` is the system prompt, `agent/agent.ts` sets the model (an OpenRouter provider from `agent/lib/openrouter.ts`, bypassing the AI Gateway), and each file in `agent/tools/` is a tool named after the file. Tools shell out to `dd-cli` (`agent/lib/dd.ts`), locally or in a Vercel Sandbox when deployed, with a fixed `--intent` that never includes Slack message text.
- **The budget is enforced in code.** `add_to_cart` re-prices the pick from DoorDash's own item details and refuses anything over the group order's spend limit, or `MEAL_BUDGET_USD` (default $25).
- **Nutrition is a tool.** `estimate_nutrition` makes its own OpenRouter call (`NUTRITION_MODEL`), which shows up as a nested `invoke_agent nutrition-estimator` under its `execute_tool` span.
- **Cards post to the session's own thread.** `activeSlackThread(ctx)` reads the channel and thread eve recorded for the session, never a tool argument, because the model could be talked into another destination.
- **Running it yourself:** `pnpm dev` starts `eve dev` with its TUI. With `DD_CLI_FIXTURES=1` it needs no DoorDash account; otherwise install `dd-cli` 0.2.2 or later and run `dd-cli login`.
