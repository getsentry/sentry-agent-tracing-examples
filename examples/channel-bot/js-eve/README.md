# `channel-bot/js-eve` — Mealbot, a DoorDash ordering bot in Slack

Migrated from [`slack-agent-eve/`](../../../slack-agent-eve/).

## What it is

A Slack bot built with [eve](https://eve.dev) 1.10.0 (`channel-bot` row, `js` column, `@sentry/node` 11.23.0, `ai` 7.1.4, `@openrouter/ai-sdk-provider` 3.1.0). A person mentions `@mealbot` in a channel or DMs it ("find me ramen for dinner"); it searches DoorDash through `dd-cli`, shows menus, adds a pick to a personal or group cart inside a budget, and ends at a checkout link. It never submits an order. eve keeps one durable session per Slack thread, and that session id is the Sentry conversation id. The cell also shows [privacy pattern 3](../../../docs/system/privacy.md), per-channel audience: prompts and replies are recorded in public channels, not in DMs.

## Scenarios

Each scenario starts `eve start` on the built app, posts as a person through the Slack Web API, and waits for the bot's reply in the thread. Slack then delivers its signed event to the app, as it would in production. `dd-cli` answers from fixtures (`DD_CLI_FIXTURES=1`), so no DoorDash account is needed.

- **`thread`** (`pnpm scenario thread`, 3 turns): in `#lunch`, thread A message 1 ("find me ramen for dinner" → `find_restaurants`); then the server is stopped and a fresh one started, and thread A message 2 ("show me the menu at Ramen Koda" → `get_menu`) lands on it; then thread B message 1 ("find me tacos for lunch" → `find_restaurants`). Proves thread A's two turns share a conversation id across processes and thread B gets its own.
- **`tool-failure`** (`pnpm scenario tool-failure`, 1 turn): asks for the options of an item; the model passes an item id the menu doesn't have, and `get_item_details` throws the way `dd-cli` does for an unknown item.
- **`dm`** (`pnpm scenario dm`, 1 turn): a DM to the bot that contains the seeded email `jane.doe@example.com`. Content must be off: AI spans keep model, tokens and timing, and the email appears nowhere in the capture.
- **`public-channel`** (`pnpm scenario public-channel`, 1 turn): the same request as a mention in `#lunch`. Content must be on.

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
- `tool-failure`: `execute_tool get_item_details` has error status, and one error event (`dd-cli fixtures: no fixture item fx-ramen-9 …`) sits in the same trace, tagged with the conversation id.
- `dm`: AI spans with model and tokens, no `gen_ai.input.messages`, `gen_ai.output.messages` or `gen_ai.system_instructions`; no request body on the `http.server` span; `jane.doe@example.com` nowhere.
- `public-channel`: the same spans with their content.
- In Sentry (project `slack-agent-eve` in `sentry-developer-experience`): **Insights → AI Agents**, and **Explore → Conversations**, where each Slack thread is one row with the Slack user in the User column.

## Gaps

| Check | Ledger entry | What happens | Draft |
| --- | --- | --- | --- |
| `agents-named`, `agent-name-on-children` | `no-agent-name` (visible) | eve's agent name reaches spans only as `gen_ai.function_id: "mealbot"` and the span name; `gen_ai.agent.name` stays empty. Same gap as `chat/js-ai-sdk`. | [`ai-sdk-agent-name.md`](../../../docs/system/drafts/ai-sdk-agent-name.md) |
| `tools-under-agent` | `tools-outside-agent` (visible) | eve runs one `streamText` per model step and executes tools between steps, so each turn has one `invoke_agent` per model call and the `execute_tool` spans have no agent parent. | [`eve-tools-outside-agent-span.md`](../../../docs/system/drafts/eve-tools-outside-agent-span.md) |
| `failed-tool-is-error` | `no-tool-error-type` (visible) | The failed `execute_tool` span has error status but no `error.type`. Same gap as `chat/js-ai-sdk`. | [`vercel-ai-tool-error-type.md`](../../../docs/system/drafts/vercel-ai-tool-error-type.md) |
| `content-off-keeps-spans` (in `dm`) | `stripped-tool-result` (visible) | The DM's tool span carries `gen_ai.tool.call.result: "{}"`, the placeholder `ai` leaves after stripping the output. No content leaks; `seeded-values-absent` still guards the DM text. | [`eve-stripped-tool-result-recorded.md`](../../../docs/system/drafts/eve-stripped-tool-result-recorded.md) |

Worked around, in [`sentry-manual.yaml`](sentry-manual.yaml):

- **`per-channel-audience`:** `Sentry.eveInstrumentation()` asks eve for full content in every audience, which records Slack DMs. `agent/instrumentation/sentry.ts` puts back a `tracePolicy` that records content only for `public` audiences ([`eve-instrumentation-records-dms.md`](../../../docs/system/drafts/eve-instrumentation-records-dms.md)).
- **`no-request-bodies`:** `@sentry/node` 11.23.0 records incoming request bodies, and Slack's event body carries the DM text. `dataCollection: { httpBodies: [] }` turns bodies off everywhere.
- **`conversation-on-errors`, `conversation-on-logs`:** the conversation id stamps only `gen_ai` spans, so `agent/hooks/sentry.ts` copies it onto the scope as a tag and the `meal.*` logs pass it explicitly ([`conversation-id-on-errors-and-logs.md`](../../../docs/system/drafts/conversation-id-on-errors-and-logs.md)).

Removed in the migration, because `@sentry/node` 11.23.0 no longer needs them: the extra `vercelAIIntegration({ recordInputs, recordOutputs })` (`eveIntegration()` now keeps eve's per-call flags from hiding content), the custom `flush` (with `eve start` the spans arrived even when the server was stopped right after the reply), `traceLifecycle: "stream"` (the v11 default), and the `environment` and `dataCollection` tuning. A one-shot `eve invoke` run was not re-checked.

## Gotchas

- Run `pnpm build` before `pnpm scenario <name>`; the script starts `eve start` on `.output/`.
- The scenario script deletes `.eve/.workflow-data` before it starts, so runs a previous scenario left unfinished don't resume inside the next one. Thread A survives the restart because the store is kept within one scenario.
- `@emulators/slack` has no `assistant.threads.setStatus`, so eve's "Thinking…" status calls get a 404 in emulated mode. eve carries on.
- Real Slack needs a public URL for the webhook. Locally that means a tunnel, and the scenario script needs `EVE_PORT` set to the port the tunnel forwards.
- Node.js 24 or later.

## Last live run

**Pending.** No live run yet: it needs a real Slack workspace, which the author did not have. The emulated run passed on 2026-12-09 (4 scenarios, `@sentry/node` 11.23.0, eve 1.10.0).

What a live run needs:

1. A Slack app created from [`slack-app-manifest.yaml`](slack-app-manifest.yaml) ("From a manifest" at api.slack.com/apps), installed in a test workspace, invited to a public channel named `lunch` (or set `SLACK_CHANNEL_NAME`), with both request URLs (Event Subscriptions and Interactivity) set to `https://<tunnel-host>/eve/v1/slack`.
2. A tunnel to a fixed local port, for example `cloudflared tunnel --url http://localhost:3000`, and `EVE_PORT=3000`.
3. These values in the environment:
   - `SLACK_BOT_TOKEN`: the app's bot token (`xoxb-…`)
   - `SLACK_SIGNING_SECRET`: Basic Information → App Credentials
   - `SLACK_USER_TOKEN`: a user token (`xoxp-…` with `chat:write`, `channels:read`, `channels:history`, `im:write` and `im:history`) for the test person the scenarios post as
   - `OPENROUTER_API_KEY`
   - `SENTRY_DSN`: the `slack-agent-eve` project's DSN, `sentry dsn list sentry-developer-experience/slack-agent-eve --json | jq -r '.data[0].dsn'`
   - `SENTRY_AUTH_TOKEN`: lets the checker confirm Sentry stored the spans, `sentry auth token | tail -1`
4. Then `pnpm --dir tools/checker check examples/channel-bot/js-eve --mode live`, and record the date, commit, SDK version, result, cost and trace links here.

## App notes

- **Architecture.** eve builds the agent from the filesystem: `agent/instructions.md` is the system prompt, `agent/agent.ts` sets the model (an OpenRouter provider from `agent/lib/openrouter.ts`, bypassing the AI Gateway), and each file in `agent/tools/` is a tool named after the file. Tools shell out to `dd-cli` (`agent/lib/dd.ts`), locally or in a Vercel Sandbox when deployed, with a fixed `--intent` that never includes Slack message text.
- **The budget is enforced in code.** `add_to_cart` re-prices the pick from DoorDash's own item details and refuses anything over the group order's spend limit, or `MEAL_BUDGET_USD` (default $25).
- **Nutrition is a tool.** `estimate_nutrition` makes its own OpenRouter call (`NUTRITION_MODEL`), which shows up as a nested `invoke_agent nutrition-estimator` under its `execute_tool` span.
- **Cards post to the session's own thread.** `activeSlackThread(ctx)` reads the channel and thread eve recorded for the session, never a tool argument, because the model could be talked into another destination.
- **Running it yourself:** `pnpm dev` starts `eve dev` with its TUI. With `DD_CLI_FIXTURES=1` it needs no DoorDash account; otherwise install `dd-cli` 0.2.2 or later and run `dd-cli login`.
