# Sentry code beyond the baseline in six agent-tracing demo apps

## Answer first

- **80 manual Sentry items** across the six apps: 32 `app`, 26 `sdk`, 12 `framework`, 10 `product`.
  By app: slack-agent-eve 20, github-harness-flue 20, storefront-commerce 18, software-factory 10,
  mistral-support 7, slack-agent-eve-otel 5.
- **Every app names its agent by hand or lacks a name** (6 of 6). **Five of six** pick the conversation
  id by hand, and all five pick a different thing (chat id, process, Slack thread, flue submission
  root, eve root session).
- **One candidate theme is wrong as stated.** "Passing any `dataCollection` key flips unlisted
  categories to all-on" is a v10 rule. In SDK 11.0.0 every category is on whether or not you pass
  `dataCollection` (source and migration guide cited below). The real problem: the v11 default is
  all-on, so 4 apps list 2 to 7 "off" switches by hand. The comments in 3 places still state the v10 rule.
- **Two workarounds look obsolete.** slack-agent-eve's extra `vercelAIIntegration({ recordInputs, recordOutputs })`
  looks redundant on SDK 11.0.0, because `eveIntegration` already lets `dataCollection.genAI` win over
  eve's per-call `false`. flue's `flue.tool.call.*` rewrite was fixed upstream. Both are checked
  against source only, not run.
- **Docs are stale in 27 places.** The root README says "three" apps in 6 places, but the repo has five
  app directories, and `slack-agent-eve-otel/` is not mentioned at all. storefront's comments say the
  content switches reach the browser, but nothing passes them there. slack-agent-eve-otel's README and
  comments describe a `beforeSendSpan` and an `agent/instrumentation.ts` that no longer exist.

Item IDs are local to this report: `E` slack-agent-eve, `O` slack-agent-eve-otel, `S` storefront-commerce,
`F` github-harness-flue, `M` mistral-support, `SF` software-factory. Theme IDs are `T1`…`T21`.

## What was audited

| Repo | Ref |
| --- | --- |
| sentry-agent-tracing-examples (apps 1–5) | worktree `<this repo>`, branch `examples-system-prd`, commit `d9c0ac3` (clean). node_modules skipped (none installed). |
| software-factory (app 6) | working tree of `~/src/software-factory`, branch `demo/cache-key-regression`, commit `8845721`. It is `origin/main` (`6aa068e`) plus 4 commits (`636adc8`, `3c42d48`, `e2c9300`, `8845721`). Nothing was checked out. Sentry differences against `origin/main` are marked "demo branch only" or "main only" below. |

Claims about SDK behaviour were checked against `getsentry/sentry-javascript` source at tag `11.0.0` in
`~/src/sentry-javascript` (read only). The AI SDK claim was checked against `ai@7.0.61` in the
older checkout `~/src/sentry-agent-tracing-examples/slack-agent-eve/node_modules/ai`
(the worktree locks 7.0.109, which was not checked).

Baseline, excluded from the inventory: `Sentry.init`/`eveInstrumentation` with `dsn` and `tracesSampleRate`,
`--import ./instrument.ts`, the `instrumentation.ts` + `onRequestError` + `onRouterTransitionStart` +
`global-error.tsx` set the Next.js wizard writes, `withSentryConfig` org/project/authToken/sourcemaps, the
flue agent's `import '../sentry.ts'` (flue's equivalent of a preload), and the OTLP exporter in the eve-otel app.

## Dating each finding

Last commit that touched each app (`git log -1 --format=%cs -- <dir>`) and the exact versions in its lockfile.
A finding is true as of that date and those versions.

| App | Last commit touching it | Locked Sentry packages | Locked framework / AI packages |
| --- | --- | --- | --- |
| slack-agent-eve | 2026-09-24 (`9a12a8b`) | `@sentry/node` 11.0.0, `@sentry/core` 11.0.0, `@sentry/server-utils` 11.0.0, `@sentry/opentelemetry` 11.0.0 | `eve` 0.63.0, `ai` 7.0.109, `@openrouter/ai-sdk-provider` 3.0.0 |
| slack-agent-eve-otel | 2026-09-23 (`6ef7253`) | none | `eve` 0.63.0, `ai` 7.0.109, `@vercel/otel` 2.1.3, `@opentelemetry/api` 1.9.1, `@openrouter/ai-sdk-provider` 3.0.0 |
| storefront-commerce | 2026-09-23 (`6ef7253`) | `@sentry/nextjs` 11.0.0, `@sentry/node` 11.0.0, `@sentry/core` 11.0.0, `@sentry/server-utils` 11.0.0, `@sentry/opentelemetry` 11.0.0 | `ai` 7.0.64, `next` 16.3.0, `@openrouter/ai-sdk-provider` 3.0.0 |
| github-harness-flue | 2026-09-23 (`6ef7253`) | `@sentry/node` 11.0.0, `@sentry/core` 11.0.0, `@sentry/server-utils` 11.0.0, `@sentry/opentelemetry` 11.0.0 | `@flue/runtime` 2.0.3, `@flue/opentelemetry` 2.0.3, `@flue/cli` 2.0.3, `@opentelemetry/api` 1.9.1 |
| mistral-support | 2026-11-18 (`a820e71`) | `@sentry/node` 11.14.0, `@sentry/core` 11.14.0, `@sentry/server-utils` 11.14.0, `@sentry/opentelemetry` 11.14.0 | `@mistralai/mistralai` 3.5.0 |
| software-factory, `demo/cache-key-regression` | 2026-09-16 (`8845721`; Sentry files last changed in `3c42d48` the same day) | `@sentry/node`, `@sentry/core`, `@sentry/server-utils`, `@sentry/opentelemetry` all 11.0.0-rc.0 | `eve` 0.54.2, `ai` 7.0.97 (AI Gateway via `ai`'s `gateway()`) |
| software-factory, `origin/main` | 2026-09-13 (`4b6919d`) | `@sentry/node`, `@sentry/core`, `@sentry/server-utils` all 11.0.0-beta.2, plus the local patch (SF10) | `eve` 0.54.2 |

The four example apps last touched in September 2026 are on SDK 11.0.0, and software-factory is on
pre-releases. For those apps, SDK findings should be re-checked against the current release (11.16.0 on
sentry-javascript master, 2026-11-20) before they go into the PRD. Only mistral-support is recent (11.14.0).

## Per-app facts

| App | Language | Sentry package (spec → locked) | Agent framework (locked) | Model access | How it runs | Automated span test |
| --- | --- | --- | --- | --- | --- | --- |
| slack-agent-eve | TypeScript | `@sentry/node` `^11.0.0` → 11.0.0 | eve 0.63.0, `ai` 7.0.109 | OpenRouter via `@openrouter/ai-sdk-provider` 3.0.0 (`anthropic/claude-sonnet-5`; nested `openai/gpt-5.6-luna`) | Slack bot (`eve dev` TUI locally; deployed on Vercel at mealbot.sentry.dev) | None. `scripts/dd-fixtures-smoke.ts` checks dd-cli fixtures, not spans. |
| slack-agent-eve-otel | TypeScript | none (no Sentry SDK); `@vercel/otel` 2.1.3, `@opentelemetry/api` 1.9.1 | eve 0.63.0, `ai` 7.0.109 | OpenRouter, same as above | Slack bot / `eve dev`, OTLP to Sentry's OTLP intake | None. README.md:42-45 runs `scripts/compare-traces.mjs`, which is not in the repo. |
| storefront-commerce | TypeScript (React) | `@sentry/nextjs` 11.0.0 → 11.0.0 | AI SDK `ai` 7.0.64 on Next.js 16.3.0 | OpenRouter via `@openrouter/ai-sdk-provider` 3.0.0 (allow-list in `lib/ai/models.ts`) | Next.js app, browser chat panel | None |
| github-harness-flue | TypeScript | `@sentry/node` 11.0.0 → 11.0.0 | `@flue/runtime` / `@flue/opentelemetry` / `@flue/cli` 2.0.3 | OpenRouter through flue's built-in `openrouter/…` provider (`x-ai/grok-4.5`, `anthropic/claude-haiku-4.5`) | CLI `flue run`, and a GitHub Action (`github-workflow/review.yml`) | None |
| mistral-support | TypeScript (Node ≥ 24.12, run with `--import`) | `@sentry/node` `^11.11.0` → 11.14.0 | none; `@mistralai/mistralai` `^3.0.0` → 3.5.0 | Mistral API directly | Terminal CLI (`pnpm start`) | Yes: `spans.test.ts`. It runs `Sentry.init` with a fake DSN, a no-op transport and `beforeSendSpan` that pushes each span's attributes into an array (spans.test.ts:10-19). It replaces `globalThis.fetch` with a fake Mistral API (non-stream and SSE stream, :21-44), runs `answer()` and the `tracing.ts` helpers, calls `Sentry.flush`, and asserts on `gen_ai.chat` spans and on the agent and tool spans (:58-86). CI: `.github/workflows/mistral-support.yml` runs it on locked versions for every change, and weekly after `pnpm update --latest`; Dependabot refreshes the lockfile weekly (`.github/dependabot.yml`). |
| software-factory (`apps/factory`) | TypeScript | `@sentry/node` 11.0.0-rc.0 (demo branch); 11.0.0-beta.2 plus a pnpm patch on main | eve 0.54.2 (`^0.54.2`), `ai` 7.0.97 | Vercel AI Gateway (`gateway()` from `ai`), all Mistral models, with `promptCacheKey` (`agent/lib/models.ts`) | eve app on Vercel, started by the `factory` label on a GitHub issue through a Vercel Connect webhook; `eve dev` locally | None in the repo. INSTRUMENTATION.md:30-32 describes an offline check ("Fake DSN, capturing transport, `MockLanguageModelV3`"), but no such file exists (`git grep MockLanguageModel` finds only the doc). `evals/replay/replay.mjs` pulls recorded `generate_content` spans *from* Sentry with the `sentry` CLI to replay prompts. It uses the spans; it does not test the instrumentation. |

## Inventory

Classes: `app` = legitimately app-specific; `sdk` = Sentry SDK should do it; `framework` = the agent
framework should expose or emit it; `product` = a Sentry product decision, such as what the UI or ingest expects.

### slack-agent-eve (E), 20 items

| ID | File:line | What | Why the app needed it | Class | Reason for the class |
| --- | --- | --- | --- | --- | --- |
| E1 | agent/instrumentation/sentry.ts:13 | `environment` falls back from `SENTRY_ENVIRONMENT` to `VERCEL_ENV` to `"development"` | A local run labels itself `production` otherwise (README.md:299-301) | app | Generic. The SDK already reads `SENTRY_ENVIRONMENT`; only the fallbacks are extra. |
| E2 | sentry.ts:14; lib/env.ts:15-22 | Sample rate parsed from `SENTRY_TRACES_SAMPLE_RATE`, guarding against `""` reading as 0 | Comment, env.ts:17-18 | app | |
| E3 | sentry.ts:19-27 | `dataCollection` turns off headers, bodies, cookies, query params, GraphQL and frame variables | Keep data from outbound calls to OpenRouter and Slack out (root README.md:38-49). The comment at sentry.ts:15-17 gives a v10 rule (see T3). | product | The v11 all-on default forces each app to write the list |
| E4 | sentry.ts:5-6, 20 | `genAI.inputs/outputs` from `SENTRY_AI_RECORD_INPUTS/OUTPUTS` | One content switch spelled the same in every demo (root README.md:33-37) | app | A privacy choice |
| E5 | sentry.ts:30 | `traceLifecycle: "stream"` | "Only streamed spans reach the ingest path that derives gen_ai.* ops" (sentry.ts:28-29) | product | Already the v11 default (root README.md:67), so the line is redundant |
| E6 | sentry.ts:34 | `vercelAIIntegration({ recordInputs, recordOutputs })` in addition to `dataCollection.genAI` | Outside `eve dev`, eve passes `recordInputs: false` per call, "and the per-call value wins" (sentry.ts:31-33; README.md:121-126) | framework | eve's default audience policy. On SDK 11.0.0, `eveIntegration` already ignores eve's per-call flag and lets `dataCollection.genAI` win (`gen-ai-recording-mode.ts`, `resolveRecording` in `vercel-ai-dc-subscriber.ts` at tag 11.0.0). The line looks redundant; not run. |
| E7 | sentry.ts:41-43 | Adds a `flush` to the eve provider: `Sentry.flush(2000)` | A reclaimed serverless isolate loses buffered streamed spans (sentry.ts:39-40; README.md:286-297: "One `eve invoke` turn created 989 spans and sent 0") | sdk | `eveInstrumentation` returns no `flush` (packages/node/src/eve.ts at 11.0.0 and on master 11.16.0) |
| E8 | agent/hooks/sentry.ts:19-20 | `getIsolationScope().setTag("gen_ai.conversation.id", …)` every step | Error events carry tags, not span attributes, so issues need the id copied (hooks/sentry.ts:6-10) | sdk | `setConversationId` reaches only gen_ai spans |
| E9 | hooks/sentry.ts:17-22 | Sets the Slack user (or `null`) on the isolation scope every step | Fills the User column in Explore > Conversations. Rewritten every step because "an isolation scope outlives the turn that wrote to it" (:12-14) | app | Which Slack user it is, is app knowledge. The scope-reuse part is sdk/framework. |
| E10 | lib/slack-user.ts:44-104 | Async `users.info` lookup, then re-applies the display name to every scope still waiting | "Explore > Conversations takes its User column from the earliest span alone" (:54-61) | product | The UI rule makes a late user lookup lose the first span |
| E11 | lib/slack-user.ts:93 | `captureException` when `users.info` fails | Otherwise a missing `users:read` scope is invisible (:90-92) | app | |
| E12 | channels/slack.ts:13-16; lib/conversation.ts:44-74 | A map from session id to Slack thread and user, stored on `globalThis` | Card tools and the Sentry hook need the Slack identity. On `globalThis` because "a Nitro step bundle can inline a second copy of this module" (conversation.ts:11-12) | app | The `globalThis` part is a framework wart |
| E13 | channels/slack.ts:55-61 | `captureException` on a fire-and-forget `ctx.send` failure | The click is already acked, so nothing else reports it (:56-58) | app | An app-owned, swallowed promise |
| E14 | lib/dd.ts:410-415 | `captureException` in `storeIsOpen` when degrading to "unknown" | "Without this the probe failure would never reach Sentry" (:412-413) | app | |
| E15 | lib/dd.ts:141-161 (throw at :158) | Throws on dd-cli envelope errors so eve marks the tool span failed | Feeds Sentry's Tool Errors widget; "not found" stays a payload (:147-150) | app | A design choice; see T9 for tools that return `{success:false}` |
| E16 | tools/estimate_nutrition.ts:52, 55 | Uses `generateText` + `Output.object` instead of `generateObject` | "in ai 7.0.x generateText publishes to [`ai:telemetry`] and generateObject does not" (:43-47). True in ai 7.0.61: `generateObject` builds a telemetry dispatcher but never calls `runInTracingChannelSpan`. | framework | The AI SDK channel does not cover `generateObject` |
| E17 | tools/estimate_nutrition.ts:54 | `telemetry: { functionId: "nutrition-estimator" }` | Names the nested `invoke_agent` span. "gen_ai.agent.name stays empty on every span on this path ([getsentry/sentry-javascript#20041](https://github.com/getsentry/sentry-javascript/issues/20041))" (:49-51). That issue was closed as not planned on 2026-10-30. | sdk | No agent-name fallback from `functionId` |
| E18 | tools/add_to_cart.ts:185-201; get_checkout_link.ts:34-41; present_meal_options.ts:147-162; present_restaurant_options.ts:100-111 | `Sentry.logger.info` business events `meal.pick.added`, `meal.checkout.offered`, `meal.option.presented`, `meal.restaurant.presented` | "spans stay the auto-instrumented system record; this log wide event is the business record" (add_to_cart.ts:180-184; README.md:265-268) | app | |
| E19 | add_to_cart.ts:199-200; get_checkout_link.ts:39-40; present_meal_options.ts:160-161; present_restaurant_options.ts:109-110 | Copies `gen_ai.conversation.id` and `user.id` onto each log by hand | Join logs to the conversation | sdk | The scope already knows both values |
| E20 | add_to_cart.ts:55-66 and the same alias in the other three tools | Type aliases, not interfaces, for log attributes | "only aliases get the implicit index signature that Sentry.logger's Record<string, unknown> attribute bag requires" | sdk | Typing friction |

### slack-agent-eve-otel (O), 5 items. No Sentry SDK in this app.

| ID | File:line | What | Why | Class | Reason |
| --- | --- | --- | --- | --- | --- |
| O1 | agent/instrumentation/otel.ts:11; lib/agent-name.ts:6 | `functionId: "mealbot"` | Match the SDK twin's agent name; otherwise eve uses the package name (otel.ts:9-10). README.md:82-85: `invoke_agent` still carries the package name, so "one turn carries two agent names" | framework | eve has no single agent-name setting that reaches every span |
| O2 | otel.ts:14 | `tracePolicy: () => ({ emit: true, recordInputs, recordOutputs })` from `SENTRY_AI_RECORD_*` | "Without an explicit decision eve records metadata only outside development, because a Slack audience counts as private" (:12-13) | framework | The content switch lives only in the framework here |
| O3 | agent/instrumentation/sentry.ts:31-58 | `runtimeContext` records the Slack identity and puts `slack.channel_id` / `slack.user_id` on spans | Card tools need the thread; spans get Slack ids (:28-30) | app | It is not `user.id`, so Sentry's user views stay empty (README.md:80) |
| O4 | sentry.ts:44-53; lib/conversation.ts:46-83 | Conversation map keyed by trace id, read through `@opentelemetry/api` | Built for a `beforeSendSpan` that had no scope (conversation.ts:6-13). That `beforeSendSpan` is gone. | app | Leftover. The SDK twin reads `ctx.session.id` in tools instead (slack-agent-eve lib/conversation.ts:72-74). |
| O5 | tools/add_to_cart.ts:198-200; get_checkout_link.ts:38-40; present_meal_options.ts:159-161; present_restaurant_options.ts:108-110 | `console.log(JSON.stringify(…))` with `gen_ai.conversation.id` and `user.id` copied in | Same business events as E18, without an SDK | app | Nothing exports these logs to Sentry ("no logs … in the OTLP path", README.md:65). The id here is `threadTs` for Slack turns (sentry.ts:44-45), while spans carry eve's session id (README.md:78-79). |

### storefront-commerce (S), 18 items

| ID | File:line | What | Why | Class | Reason |
| --- | --- | --- | --- | --- | --- |
| S1 | sentry.server.config.ts:13; sentry.edge.config.ts:11 | `traceLifecycle: "stream"` | A failed tool span keeps its failure reason (server:9-12, [issue #15](https://github.com/getsentry/sentry-agent-tracing-examples/issues/15), still open) | product | Already the v11 default |
| S2 | sentry.server.config.ts:18-26; sentry.edge.config.ts:13-21; instrumentation-client.ts:11-19 | `dataCollection` off-list, written three times (the client also sets `userInfo: true`, which is the default) | Keep request data out (README.md:41-45, which states the v10 rule) | product | All-on default |
| S3 | lib/sentry-content-capture.ts:14-24; server:19; edge:14 | `genAI` from `SENTRY_AI_RECORD_*` | One switch for "all three runtimes" (:1-3), but the browser never receives it (see stale docs) | app | |
| S4 | sentry.server.config.ts:32; sentry.edge.config.ts:25; instrumentation-client.ts:31 | Global-scope or up-front `setUser(DEMO_USER)` | Page renders and server actions never call `setUser` (server:29-31) | app | A fixed demo shopper |
| S5 | instrumentation-client.ts:25 | `replayIntegration({ maskAllText: false, blockAllMedia: false })` | Fictional shopper (:21-24; root README.md:50-56) | app | |
| S6 | next.config.ts:29 | `tunnelRoute: true` | Readers behind ad blockers (:26-28) | app | Generic, not agent-related |
| S7 | app/api/chat/route.ts:40 | `Sentry.setUser(DEMO_USER)` per request | Attribute the turn to the shopper (:37-39) | app | |
| S8 | route.ts:41-42 | `Sentry.setConversationId(id)` from the `useChat` id, before the AI call | One chat session is one Conversation (:37-39) | app | Choosing what a conversation is |
| S9 | route.ts:46 | `getIsolationScope().setTag("gen_ai.conversation.id", id)` | "setConversationId only reaches gen_ai spans (it registers a spanStart handler)" (:43-45) | sdk | |
| S10 | route.ts:57-60 | `telemetry.functionId: "shopping-assistant"` | "functionId names the agent in Sentry's AI Agents dashboard" (:57) | framework | The AI SDK call has no agent-name field besides `functionId` |
| S11 | route.ts:64-66 | `streamText({ onError })` calls `captureException` | "streamText resolves rather than throws … Sentry's vercel-ai subscriber only fails the span, so … a bad key or a provider 5xx creates no issue" (:61-63) | sdk | |
| S12 | lib/ai/tools.ts:60 (and route.ts:55); tools.ts:172-178 | Passes the conversation id into `createTools`; `Sentry.logger.info("commerce.refund.issued", { …, "gen_ai.conversation.id" })` | Domain logs joined to the chat (tools.ts:57-59) | app | The log is app; copying the id is sdk (T6) |
| S13 | lib/db/index.ts:32-50 | `Sentry.startSpan` `db.query` spans around a fake in-memory DB | Make Queries insights work for a fake DB (:26-31) | app | A real driver would be auto-instrumented |
| S14 | lib/payments.ts:15-39 | `startSpan` `http.client` for a fake payment gateway, plus `setAttribute("http.response.status_code", 201)` | Show a gateway hop (:3-5) | app | |
| S15 | components/cart/actions.ts:35, 62, 110 | `captureException` in server-action `catch` blocks | "Server actions return their error to the form instead of throwing, so Next never reaches the onRequestError hook" (:32-34) | app | The app catches and returns the error itself; no SDK can see a handled error |
| S16 | components/cart/actions.ts:105-108 | `Sentry.logger.info("commerce.cart.updated", …)` | Domain log | app | |
| S17 | app/error.tsx:16-18 | `captureException` in a route error boundary | "Next stops the error here and it never reaches Sentry's global handlers" (:6-8) | sdk | Could be wired by `@sentry/nextjs` |
| S18 | lib/ai/models.ts:3-6 (list follows) | Model allow-list | "Sentry refreshes its pricing table from OpenRouter … an invented one silently costs nothing" (:3-6; README.md:89-93) | product | Pricing lookup by model id |

Supporting evidence, no extra code: tools.ts:160-164 throws on purpose because the integration captures
tool errors with mechanism `auto.vercelai.channel`. This shows thrown tool errors *are* captured automatically.

### github-harness-flue (F), 20 items. All in `src/sentry.ts` except F20.

| ID | File:line | What | Why | Class | Reason |
| --- | --- | --- | --- | --- | --- |
| F1 | sentry.ts:159 | `environment` from `SENTRY_ENVIRONMENT` / `NODE_ENV` | | app | |
| F2 | sentry.ts:75-76, 462-470 | Sample-rate parsing with a warning on bad values | | app | |
| F3 | sentry.ts:161 | `enableOpenTelemetrySetup: true` | Make Sentry the global OTel tracer so flue's spans flow (:286-287; README.md:27-28) | sdk | OTel bridge for an OTel-only framework |
| F4 | sentry.ts:295-312 | `instrument(createOpenTelemetryInstrumentation({ content, logger }))` | Registers flue's OTel GenAI adapter | sdk | No Sentry flue integration; the app wires the framework adapter by hand |
| F5 | sentry.ts:166-174 | `dataCollection` off-list | README.md:130-134 (states the v11 rule correctly) | product | All-on default |
| F6 | sentry.ts:73-74, 167; 397-426 | The same `SENTRY_AI_RECORD_*` pair drives `dataCollection.genAI` *and* the adapter's `content.transform` | The adapter "reads no Sentry option" (:68-72; README.md:121-126, 160-162) | framework | |
| F7 | sentry.ts:126, 140-153, 402-404 | Redacts sensitive key names and truncates gen_ai content to 16 KiB | "the SDK's redaction of sensitive key names is a denylist" (README.md:132-133) | sdk | |
| F8 | sentry.ts:178 | `traceLifecycle: 'stream'` | Ingest derives gen_ai ops only from streamed spans (:175-177) | product | Redundant default |
| F9 | sentry.ts:179-193 | `beforeSendSpan` moves `flue.tool.call.{arguments,result}` to `gen_ai.tool.call.*` | [withastro/flue#568](https://github.com/withastro/flue/issues/568) | framework | Fixed upstream by [withastro/flue#748](https://github.com/withastro/flue/pull/748) (merged 2026-09-22). The demo pins 2.0.3; releases 2.1.1+ came after the merge, but which release carries it is unverified. |
| F10 | sentry.ts:91-98, 195-215, 240-243 | Rewrites `gen_ai.conversation.id` to the submission's first (root) conversation; keeps the child id as `flue.conversation.id` | "one review splits into three rows"; flue "never puts [the parent link] on the span" (:91-97; README.md:149-153) | framework | Sentry's UI groups strictly by the attribute (product), but flue knows the parent |
| F11 | sentry.ts:100-103, 200-201, 244-246 | Sets `gen_ai.agent.name` to the subagent learned from `task_start` | "a subagent's `chat` span arrives labelled with the lead's name" (:100-102) | framework | |
| F12 | sentry.ts:78-89, 219-220 | Filters 7 Sentry AI integrations out of the defaults | "those integrations would double-count every model call" (:78-80) | sdk | The SDK could detect a second gen_ai emitter |
| F13 | sentry.ts:223-227 | `Sentry.setUser({ id: GITHUB_ACTOR })` | Conversations User column (:223-225) | app | |
| F14 | sentry.ts:105-117, 248-271, 335-346, 388-392, 428-454 | Turns flue `operation` / `submission_settled` failures into issues, de-duplicated by type and message | flue reports failures as observations; nested operations re-report one failure (:105-116) | sdk | flue already gives classified `errorInfo`; a Sentry flue integration would capture it |
| F15 | sentry.ts:272-275, 314-333 | Submission-recovery events become Sentry logs (`warn`/`error`) | Retries are not issues (:314-319) | sdk | |
| F16 | sentry.ts:276-278, 366-378 | flue `log` events become `Sentry.logger[level]` with `flue.log.*` attributes and redaction | Tool `log.info` reaches Sentry Logs (README.md:107-108) | sdk | |
| F17 | sentry.ts:298-310 | The adapter's OTel log records go to `Sentry.logger` with severity mapping, skipping the duplicate recovery record | Sentry registers no OTel logger provider. The comment at :288-291 also notes there is no meter provider, so `gen_ai.client.token.usage` metrics are dropped. | sdk | |
| F18 | sentry.ts:229-233, 281-283 | Registers the bridge before the adapter; `dispose` awaits `Sentry.flush(2000)` | Otherwise spans are stranded in the buffer on abort or exit (:229-233; README.md:163-165) | sdk | |
| F19 | sentry.ts:27-44, 348-364 | Copies the `flue.*` ids and the root `gen_ai.conversation.id` onto issues and logs as tags | "one search term pivots across a run's spans, logs, and issues" (:27-31) | sdk | |
| F20 | src/agents/review.ts:159-163 | `ReviewLead.agentName = 'review-lead'` | Kebab-case so the lead groups with its subagents | app | The name is a choice; flue defaults to the function name |

### mistral-support (M), 7 items

| ID | File:line | What | Why | Class | Reason |
| --- | --- | --- | --- | --- | --- |
| M1 | instrument.ts:6-10 | `dataCollection`: `genAI` true/true (the v11 default), `httpBodies: []`, `stackFrameVariables: false` | README.md:63-69 | product | Only 2 categories are turned off; headers, cookies and query params stay on |
| M2 | app.ts:7-8 | `Sentry.setConversationId(randomUUID())` once per process | Both chat calls share it (README.md:37) | app | One process is one conversation |
| M3 | app.ts:31, 36 | `Sentry.flush(2000)` after every turn and at exit | No comment. Inferred: a CLI process. | sdk | No drain on process exit |
| M4 | tracing.ts:5-24 | Hand-written `invoke_agent` span with `gen_ai.operation.name` and `gen_ai.agent.name`, plus `captureException` | "Without the optional helpers, [the two calls] can be in separate traces" (README.md:37-38) | sdk | A provider-level integration has no agent concept; a helper could. **Not wired into the app by default** (README.md:42). |
| M5 | tracing.ts:26-51 | Hand-written `execute_tool` span: tool name, call id, arguments, result, `setStatus({ code: 2 })`, `error.type` | "The local lookup has no execution span" (README.md:38) | sdk | The app owns the tool loop; a helper would standardise the attributes |
| M6 | tracing.ts:36-37, 43 | Tool arguments and result are recorded regardless of `dataCollection.genAI` | "the integration options do not control them" (README.md:68-69) | sdk | Manual gen_ai spans should respect the switch |
| M7 | tracing.ts:12, 33 | `gen_ai.agent.name: "Order Support"` repeated on each span | | sdk | No agent name carried to child spans. Also not kebab-case, unlike the root README's convention (README.md:29-32). |

### software-factory (SF), 10 items. Ref: `demo/cache-key-regression` working tree.

| ID | File:line | What | Why | Class | Reason |
| --- | --- | --- | --- | --- | --- |
| SF1 | apps/factory/agent/instrumentation.ts:41-47 | `scope.setPropagationContext({ traceId: sha256(rootSessionId)[0:32], sampleRand })` at every `step.started` | Every station of one issue shares a trace, using eve's own scheme (:29-33) | sdk | A Sentry eve setup could align trace ids with eve's root session |
| SF2 | instrumentation.ts:84 | `httpIntegration({ disableIncomingRequestSpans: true })` | eve's per-step workflow requests "would otherwise become the trace root and split one issue into many traces" (INSTRUMENTATION.md:28) | sdk | |
| SF3 | instrumentation.ts:48-55 | `scope.setAttributes` with `factory.issue_number`, `factory.issue_title` (demo branch only, commit `636adc8`) and `factory.root_session_id` | Filter by issue (README.md:50) | app | `root_session_id` equals the conversation id, so logs carry it under another key (T6) |
| SF4 | instrumentation.ts:15-21, 56 | `factory.station` from `channel.metadata.name` | Name the station | framework | It always reads `subagent` (INSTRUMENTATION.md:42): eve does not expose the subagent name there |
| SF5 | instrumentation.ts:62-81 | `beforeSendSpan` sets `gen_ai.response.model` to the requested model and keeps the served alias in `factory.served_model` | "Sentry prices a call from the name in the response. The alias still carries the previous generation's price list, so the bill reads about four times the gateway invoice" (:62-66) | product | Demo branch only (commit `636adc8`) |
| SF6 | instrumentation.ts:83 | `consoleLoggingIntegration()` | console output becomes Sentry Logs (INSTRUMENTATION.md:25) | app | An opt-in choice |
| SF7 | instrumentation.ts:85-88 | `vercelAIIntegration({ recordInputs: true, recordOutputs: true })` | eve's channel audience policy resolves to `false` outside `eve dev` (:85-87; AGENTS.md:8) | framework | This app uses plain `init`, not `eveInstrumentation`, so the SDK's eve mode does not apply |
| SF8 | agent/hooks/sentry.ts:5 and agent/subagents/{analyst,classifier,implementer,researcher,reviewer}/hooks/sentry.ts:5 | `defineHook(eveConversationHook({ getConversationId }))`, six identical files | "a declared subagent inherits no hooks from the root agent" (INSTRUMENTATION.md:6) | framework | Demo branch only. On main: `setConversationId(rootSessionId)` in `step.started` (`origin/main:apps/factory/agent/instrumentation.ts:49`). |
| SF9 | agent/lib/sentry-conversation.ts:14-19 | `getConversationId` returns `session.parent?.rootSessionId ?? session.id`, casting to eve's `HookContext` | All stations of one issue form one conversation. The SDK "types the hook context as `{ session: { id } }` only" (:9-12) | app | Choosing the conversation is app; the typing gap is sdk |
| SF10 | main only: `patches/@sentry__server-utils@11.0.0-beta.2.patch` (134 lines), registered in `origin/main:pnpm-workspace.yaml` `patchedDependencies` | Patches the SDK to write `gen_ai.usage.cache_read/creation.input_tokens` | Cached-token counts in Sentry (`origin/main:AGENTS.md:5`) | sdk | Gone on the demo branch after moving to 11.0.0-rc.0; INSTRUMENTATION.md:36 shows `cache_read` at runtime |

Known gaps with no code, documented in INSTRUMENTATION.md:40-43:
- No span carries `gen_ai.agent.name`, so "the conversation flow of a real run is empty".
- Tools that return `{ success: false }` end with span status `ok`. Examples: implementer `tools/push_branch.ts:40, 48, 57, 71` and reviewer `tools/checkout_branch.ts:27, 41`.
- No `flush` is configured. The production run still delivered all 49 model calls (INSTRUMENTATION.md:38).

## Themes

"Apps affected" counts apps with code for the theme. Apps where the problem shows only in docs or as a gap are listed separately.

| ID | Theme | Verdict | Apps affected (of 6) | Evidence |
| --- | --- | --- | --- | --- |
| T1 | Conversation id set by hand; each app defines "conversation" differently | Confirmed | 5 with code: S, M, F, SF, O. E needs none for spans (the eve provider sets the session id). | S8 (chat id), M2 (one process), F10 (flue submission root), SF8/SF9 (eve root session, across subagents), O3/O5 (Slack `threadTs`, logs only). Five different definitions. |
| T2 | Content-capture switch duplicated between SDK and framework | Confirmed | 3 set both: E (E4+E6), F (F6), SF (SF7). O sets only the framework switch (O2). S and M set only `dataCollection`. M6: manual spans ignore the switch. | E6 is likely redundant on SDK 11.0.0 (eve mode lets `dataCollection.genAI` win). The real duplication is in F (flue's adapter reads no Sentry option) and SF (plain `init`, so eve's per-call flag wins). |
| T3 | "Passing any `dataCollection` key flips unlisted categories to all-on" | **Refuted as stated.** Real theme: the v11 all-on default forces apps to list every "off", and docs state the v10 rule. | 4 list off-switches: E3, S2 (×3 files), F5, M1 (only 2 categories) | At SDK 11.0.0, `resolveDataCollectionOptions` (packages/core/src/utils/data-collection/resolveDataCollectionOptions.ts) uses the same all-on DEFAULTS whether `dataCollection` is passed or not. MIGRATION.md at tag 11.0.0, lines 174-189: "In v11, leaving `dataCollection` unset collects the categories below by default." The v10 rule (CHANGELOG.md at 11.0.0, lines 2048-2054) is what slack-agent-eve sentry.ts:15-17, root README.md:46-49 and storefront README.md:41-45 describe. flue README.md:133-134 has it right. Categories nobody lists stay on: `userInfo`, `databaseQueryData`, `queues` (and `frameContextLines` at 5). |
| T4 | Agent name missing or wrong | Confirmed | 6 | S10, E17 (nested call has none; [#20041](https://github.com/getsentry/sentry-javascript/issues/20041) closed as not planned; the main agent name comes from package.json `"name": "mealbot"`), O1 (two names per turn, README.md:82-85), F11 + F20, M7, SF4 + SF gap (no `gen_ai.agent.name` at all). |
| T5 | Subagent work rolled up to the root conversation by hand | Confirmed | 2 (both apps that have subagents): F10, SF8/SF9 | SF needs one hook file per subagent, and the SDK hook context is not typed with `session.parent`. E's nested model call stays in its session automatically. |
| T6 | Conversation id copied by hand onto errors and logs | Confirmed | 4: E8 + E19, S9 + S12, F19, O5. SF puts the same value on logs as `factory.root_session_id` (SF3). M copies nothing, so its errors and logs carry no conversation id. | storefront route.ts:43-45 explains why: `setConversationId` only reaches gen_ai spans. |
| T7 | Manual flush for streamed spans | Confirmed | 3: E7, F18, M3 | slack-agent-eve README.md:286-297: `eve invoke` sent 0 of 989 spans; "@sentry/node registers no drain on process exit". SF has no flush and still delivered on Vercel. |
| T8 | One trace per turn (or per run) across steps | Partly confirmed; framing varies | 2 with code: SF1 + SF2 (one trace per issue across stations), M4 (optional, unwired) | Symptoms in docs only: E README.md:246, 257 (each step is its own segment); eve-otel README.md:62-64 (second-step `invoke_agent` ingested as `op: http`); flue README.md:117-119 (MCP connection setup lands in separate traces). |
| T9 | Errors not captured automatically | Confirmed, but three different causes | Manual capture in S (S11, S15, S17), F (F14), M (M4). App-level swallowed errors in E (E11, E13, E14). `{success:false}` tools: SF gap; E15 throws on purpose to avoid it. | Causes: (a) `streamText` resolves instead of throwing (S11): sdk. (b) A framework turns failures into observations (F14) or the app uses a raw provider (M4): sdk. (c) Server actions and boundaries (S15 is the app's own catch; S17 is a Next boundary). Counter-evidence: thrown tool errors *are* captured (storefront tools.ts:160-164; INSTRUMENTATION.md:24). |
| T10 | Duplicate gen_ai emitter filtered by hand | Confirmed, narrow | 1: F12 | Root README.md:51-65 sets the rule. SF avoids it by not using OTel (INSTRUMENTATION.md:12-14). E relies on eve registering no tracer provider (E README.md:106-109). |
| T11 (new) | User identity put on spans for the Conversations User column | New | 4: E9 + E10, S4 + S7, F13, O3 (as `slack.user_id`, not `user.id`) | The UI takes the User column from the earliest span only (slack-user.ts:58-61). The dashboard script groups spend by `user.id` (dashboards/llm-spend-per-user.sh:99-109). |
| T12 (new) | Cost keyed on the model name | New | 2: SF5 (rewrites `gen_ai.response.model`; bill about 4× too high), S18 (allow-list, because an unknown id "silently costs nothing") | flue README.md:106 "priced from the raw OpenRouter model IDs". The dashboard groups by `gen_ai.response.model` (llm-spend-per-user.sh:103-115). Product. |
| T13 (new) | Repairing spans the emitter got wrong | New | 3: F9 (tool payload keys; fixed upstream), SF10 (cached tokens; fixed in 11.0.0-rc.0), O (span description empty and `invoke_agent` named after the model at eve 0.62; fixed by eve 0.63, README.md:52-57, 81) | Each one disappears on upgrade. A cheap backlog item: delete them. |
| T14 (new) | Correlation state kept in global, size-capped maps because hooks or `beforeSendSpan` lack session context | New | 3: F (3 maps, capped at 256, :98-122), O4 (trace-id map), E12 (`globalThis` because Nitro duplicates modules) | framework/sdk |
| T15 (new) | Non-AI span noise and trace roots from framework HTTP | New | 1 with code: SF2 | E README.md:110-117: 147 of 151 spans are `http.*`, 108 from the dev server's calls to itself; README.md:134-138: `ignoreSpans` only sees start-time names when streaming. |
| T16 (new) | Options set explicitly to their v11 default | New | 4: `traceLifecycle: "stream"` in E5, S1, F8; `genAI: true/true` in M1; `userInfo: true` in S2 (client) | Left over from older docs and ingest; inflates the "manual" list. |
| T17 (new) | Hand-written gen_ai agent and tool spans for a raw provider SDK | New | 1: M4–M7 | Raw attribute names, a repeated agent name, and content that ignores `dataCollection`. Candidate for an SDK helper. |
| T18 (new) | Framework hooks do not reach subagents, so setup is copied per agent | New | 1: SF8 (6 identical files) | framework |
| T19 (new) | Wiring a framework's own telemetry stream into Sentry (no Sentry integration exists) | New | 1: F3, F4, F14–F19 (about 300 lines) | The largest single block of manual code across the six apps. A candidate for a `Sentry.flueIntegration`, the way `eveInstrumentation` exists for eve. |
| T20 (new, app-legit) | Business logs through `Sentry.logger` | App-specific; keep out of the backlog except the id-copying part (T6) | 3: E18, S12/S16, F16 | |
| T21 (new, app-legit) | Hand-built non-AI spans for fake backends | App-specific | 1: S13, S14 | Would be automatic with a real driver. |

## Stale or wrong docs and comments

| # | Location | What it says | What is actually there |
| --- | --- | --- | --- |
| 1 | README.md:3, 23, 25, 33, 67, 103 | "Three runnable apps", "What the three have in common", "all three", "the three demos" | Five app directories. `slack-agent-eve-otel/` is not mentioned anywhere in README.md. mistral-support appears only under "Mistral Example" (:18-21). The emitter table (:55-61) lists three apps. |
| 2 | README.md:21 | "The SDK examples use Sentry `11.0.0`." | mistral-support/package.json:16 `^11.11.0`, locked 11.14.0 (pnpm-lock.yaml:14-16). |
| 3 | README.md:33-37 | "Each demo passes the pair to `dataCollection.genAI` … and to its framework's own content switch" | storefront passes no framework switch, and its browser init (instrumentation-client.ts:4-27) passes no `genAI` at all. |
| 4 | README.md:46-49; slack-agent-eve/agent/instrumentation/sentry.ts:15-17; storefront-commerce/README.md:41-45 | "supplying `dataCollection` at all switches the baseline to the SDK's defaults, which are all-on" | A v10 rule. In v11, all-on is the default whether or not the option is passed (see T3). flue README.md:133-134 states it correctly. |
| 5 | README.md:40-44 | Data categories "are turned off in all five app `Sentry.init` blocks" | True for the five blocks named. mistral-support/instrument.ts:6-10 leaves headers, cookies and query params on. |
| 6 | slack-agent-eve/agent/instrumentation/sentry.ts:31-33; slack-agent-eve/README.md:121-126 | eve's per-call `recordInputs: false` "wins over `dataCollection.genAI`", so the integration option is required | At 11.0.0, `eveInstrumentation` adds `eveIntegration`, which makes `dataCollection.genAI` outrank eve's per-call flag (`resolveRecording`, vercel-ai-dc-subscriber.ts at tag 11.0.0). Source only, not run. |
| 7 | slack-agent-eve/README.md:98-104 (and :72) | The provider's "`flush` drains the span buffer before a session idles" | The provider has no `flush` (packages/node/src/eve.ts at 11.0.0). The app adds it at instrumentation/sentry.ts:41-43. |
| 8 | slack-agent-eve/README.md:284 | "including the duplicate spans above" | No duplicate spans are described above that line. |
| 9 | slack-agent-eve/package.json:20 | depends on `@vercel/otel` | Nothing imports it (`git grep` finds only README prose). |
| 10 | slack-agent-eve/agent/tools/estimate_nutrition.ts:44-51 | :44-47 `generateObject` does not publish to `ai:telemetry` | **Accurate** for ai 7.0.61 (checked in dist); 7.0.109 (locked) not checked. |
| 10b | same file :49-51; README.md:29-32 | :49-51 cites [#20041](https://github.com/getsentry/sentry-javascript/issues/20041) for the empty `gen_ai.agent.name`; the root README lists "`mealbot` (with the `nutrition-estimator` tool call)" as a fixed agent name | #20041 was closed as not planned on 2026-10-30, so the empty name is permanent. The nested call has no `gen_ai.agent.name`; `nutrition-estimator` is only the span name and `gen_ai.function_id`. |
| 11 | slack-agent-eve-otel/README.md:9 | slack-agent-eve uses "`Sentry.init` in `agent/instrumentation.ts`" | It uses `Sentry.eveInstrumentation` in `agent/instrumentation/sentry.ts`. |
| 12 | slack-agent-eve-otel/README.md:11, 56-57 | slack-agent-eve has `beforeSendSpan` and renames `invoke_agent` in it | slack-agent-eve has no `beforeSendSpan`. |
| 13 | slack-agent-eve-otel/README.md:45 | `node scripts/compare-traces.mjs` | No `scripts/` directory in the app. |
| 14 | slack-agent-eve-otel/README.md:73-74 | "`../slack-agent-eve` stays on eve 0.34.0 … its setup cannot work" on 0.63 | slack-agent-eve pins `eve` 0.63.0 (package.json:23) and works through `eveInstrumentation`. |
| 15 | slack-agent-eve-otel/agent/lib/agent-name.ts:3-4 | the fallback is "the package name (doordash-agent)" | The package is `doordash-agent-otel` (package.json:2; README.md:83). |
| 16 | slack-agent-eve-otel/agent/lib/conversation.ts:3-10, 93-94 | "tool code and beforeSendSpan read it back"; "`step.started` knows the real pair" | No `beforeSendSpan`; identity now comes from `runtimeContext` (instrumentation/sentry.ts:31-58). |
| 17 | slack-agent-eve-otel/agent/tools/estimate_nutrition.ts:44-54 | "the beforeSendSpan derivation in ../slack-agent-eve/agent/instrumentation.ts, since that demo filters the vercelAI integration out" | That file does not exist; slack-agent-eve does not filter vercelAI (README.md:59); this app has no `beforeSendSpan`. |
| 18 | slack-agent-eve-otel/agent/tools/add_to_cart.ts:55-56; get_checkout_link.ts:6-7; present_meal_options.ts:32-33; present_restaurant_options.ts:24-25 | "Sentry.logger's Record<string, unknown> attribute bag requires" | These tools use `console.log`; there is no Sentry SDK. |
| 19 | slack-agent-eve-otel/.env.example:9-10 | "(dataCollection.genAI.inputs + eve recordInputs)" | No SDK, so no `dataCollection`. |
| 20 | slack-agent-eve-otel/agent/instrumentation/sentry.ts:44-45 vs README.md:78-79 | Logs use `threadTs` as `gen_ai.conversation.id` for Slack turns | Spans carry eve's session id, so log and span ids differ for the same thread. Inferred from code, not run. |
| 21 | storefront-commerce/lib/sentry-content-capture.ts:1-12; .env.example:18-19; README.md:38-40 | One switch for "server, edge, browser"; "next.config.ts mirrors the operator-facing pair into [`NEXT_PUBLIC_*`]"; "The build mirrors both into NEXT_PUBLIC_ copies" | next.config.ts:4-18 has no `env` mirror. instrumentation-client.ts does not import `GEN_AI_CONTENT_CAPTURE` and sets no `genAI`. **The switches do not reach the browser config.** |
| 22 | storefront-commerce/instrumentation-client.ts:22-23 | "This outranks GEN_AI_CONTENT_CAPTURE above" | Nothing named that exists in this file. |
| 23 | github-harness-flue/github-workflow/review.yml:21 | `run: npm ci` | The project ships `pnpm-lock.yaml` and no `package-lock.json`, so `npm ci` fails. |
| 24 | github-harness-flue/src/sentry.ts:179-181 | Workaround for withastro/flue#568; line 181 is an empty `//` | Fixed upstream by flue PR #748 (merged 2026-09-22); the demo pins 2.0.3. |
| 25 | software-factory/README.md:5, 54-57 (same on main) | Sentry "in `agent/instrumentation/`"; "`sentry.ts` starts the SDK and `sentry-spans.ts` hands Sentry's span processor to eve's OpenTelemetry pipeline" | A single `agent/instrumentation.ts`, no OTel. INSTRUMENTATION.md:12-14 says OTel is not used and `SentrySpanProcessor` no longer exists. |
| 26 | software-factory/AGENTS.md:8 | "`agent/instrumentation.ts` is the single instrumentation file" | The same line then lists the `hooks/sentry.ts` files. There are 6 hook files plus `lib/sentry-conversation.ts`. |
| 27 | software-factory/apps/factory/INSTRUMENTATION.md:22, 28, 30-32 | :22 "`vercelAIIntegration`: on by default, needs no options"; :28 `httpIntegration` "is the one non-default option"; :30-32 an offline attribute check | instrumentation.ts:88 passes `recordInputs`/`recordOutputs`, and :62-81 adds `beforeSendSpan` (demo branch). No test file exists. |

## Notes on method

- Line numbers are from the refs above. software-factory lines are from the demo branch unless marked `origin/main:`.
- "Verified" means read in source at the stated version. Nothing was run, and no Sentry project was queried.
- Out of scope but Sentry-related: github-harness-flue's review agent *uses* Sentry through the hosted MCP
  server (`src/agents/review.ts:42-58`). That is product functionality, not telemetry, so it is not inventoried.
