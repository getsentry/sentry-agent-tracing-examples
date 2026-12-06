# Sentry JS SDK: AI agent tracing, checked against `origin/develop`

**Source read:** getsentry/sentry-javascript `origin/develop` at `82e7035d851d2506fb1255b899d2e9d758ecd287`. Commit date 2026-12-05 06:50 +01:00 ("fix(mcp): Default `addFeedbackTool`'s `serverName`…", [#27183](https://github.com/getsentry/sentry-javascript/pull/27183)). All `path:line` refs are on that commit.

**Latest release:** `11.23.0`, tagged 2026-12-02. The `## Unreleased` section of `CHANGELOG.md` is empty. Major tags: `11.0.0` on 2026-09-23, `10.0.0` on 2025-07-31.

**How the dates were found.**
- *Commit* = the commit on develop that introduced the cited code (`git log --reverse -S`), with its commit date.
- *Released* = the first stable tag that contains it, with the tag date.
- For each integration, *first in @sentry/node* = the first stable tag whose `packages/node/src/index.ts` exports it. This is a binary search over tags 8.0.0 → 11.23.0.
- When code moved between packages, I searched the old paths too. Where the first search missed an older path (Vercel AI v7, conversation id), I checked by hand and corrected it.

Terms used below:
- **Channel injection** (the code calls it "orchestrion"): at module-load time the SDK rewrites a library's methods so they publish to Node `diagnostics_channel`. Sentry integrations subscribe to those channels.
- **Runtime hook**: the module hooks that do this rewriting at runtime.

---

## 1. Where AI integrations live, and what each needs — CORRECTED (several details)

**Location — VERIFIED** (as of develop 2026-12-05).
- Logic: `packages/server-utils/src/ai/<provider>/`. Integration wrappers: `packages/server-utils/src/integrations/<provider>.ts`.
- Exceptions: Vercel AI in `integrations/vercel-ai/`; MCP server in `packages/core/src/integrations/mcp-server/`; Cloudflare Agents in `packages/cloudflare/src/instrumentations/agents/`; eve in `packages/node/src/eve.ts`.
- The layout rule is `.agents/skills/add-ai-integration/SKILL.md:39-44`, from commit `92d3a99da6` (2026-09-10), released in 11.0.0 (2026-09-23).

**Default-on — CORRECTED.** AI integrations are on by default only when tracing is enabled.
- `packages/node/src/sdk/index.ts:90-95` adds them only if `hasSpansEnabled(options)`.
- So with no `tracesSampleRate` (option or `SENTRY_TRACES_SAMPLE_RATE`), no AI integration is installed.
- This gating has been in place since at least `9.0.0` (2025-02-10).
- The list is `server-utils/src/integrations/index.ts:62-76`.
- `mcpServerIntegration` is in `getErrorIntegrations()` (`:89-99`), so it is on even without tracing.

| Integration | Export | First exported by @sentry/node | In Node default list since | What makes it record |
|---|---|---|---|---|
| Vercel AI | `vercelAIIntegration` | 8.55.0 (2025-02-12) | 8.43.0 (2024-12-10) | `ai` ≥ 7 publishes its own `ai:telemetry` channel, so it needs **no** injection (`integrations/vercel-ai/index.ts:21-26`). Support for that channel came in commit `3bfeb64e31` (2026-06-25), released 10.62.0 (2026-06-26). `ai` 4–6 needs injection (`orchestrion/config/vercel-ai.ts:20-31`; channel-based by default since 11.0.0). Not on Edge (`MIGRATION.md:293`, 11.0.0). |
| OpenAI | `openAIIntegration`; manual `instrumentOpenAiClient` (10.31.0, 2025-12-16) | 9.40.0 (2025-07-17) | 9.40.0 | channel injection (the default mechanism since 11.0.0) |
| Anthropic | `anthropicAIIntegration`; manual `instrumentAnthropicAiClient` (10.38.0, 2026-01-29) | 10.6.0 (2025-08-26) | 10.6.0 | channel injection |
| Google GenAI | `googleGenAIIntegration` | 10.13.0 (2025-09-22) | 10.13.0 | channel injection |
| Mistral | `mistralAIIntegration` | 11.0.0 (2026-09-23) | 11.0.0 | channel injection |
| Groq | `groqIntegration` | 11.0.0 | 11.0.0 | channel injection (OpenAI-compatible factory) |
| Together AI | `togetherAIIntegration` | 11.0.0 | 11.0.0 | channel injection |
| LangChain | `langChainIntegration`; manual `createLangChainCallbackHandler` | 10.22.0 (2025-10-23) | 10.22.0 | Channel injection. It turns off raw provider spans (`integrations/langchain.ts:37-54`). The skip mechanism dates from 10.26.0 (2025-11-19). |
| LangGraph | `langGraphIntegration`; manual `instrumentStateGraphCompile` (10.38.0) | 10.26.0 (2025-11-19) | 10.26.0 | Channel injection. `compile({name})` is **not required** for spans; it only sets the agent name (`ai/langgraph/agent-span.ts:91-96`, behavior since 10.26.0). |
| Mastra | `mastraIntegration`, `SentryMastraExporter` | 11.0.0 | 11.0.0 | channel injection registers an exporter; commit `98330dec31` (2026-09-07) |
| pi-ai | `piAiIntegration` | 11.13.0 (2026-11-16) | 11.13.0 | channel injection |
| pi-durable | `piDurableIntegration` | 11.6.0 (2026-10-08) | 11.6.0 | channel injection |
| TypeSafe | `typesafeIntegration` | 11.1.0 (2026-09-28) | 11.1.0 | channel injection |
| MCP server | `mcpServerIntegration` (automatic); manual `wrapMcpServerWithSentry` | automatic: 11.1.0 (2026-09-28); manual: 9.15.0 (2025-04-29) | 11.1.0, **even without tracing** | channel injection on the `McpServer` constructor |
| TanStack AI | `tanstackAIIntegration` | 11.21.0 (2026-11-30) | **never; opt-in** — VERIFIED | channel injection on `@tanstack/ai` `chat()` |
| Flue | `createFlueInstrumentation` | 11.0.0 | **never; opt-in** — VERIFIED | On Node, call `instrument(Sentry.createFlueInstrumentation())` from `@flue/runtime`. `flueIntegration` is auto-added only by the Cloudflare Vite plugin (`channel-integration-definitions.ts:56`). |
| Bedrock | `awsIntegration` | — | Sentry-built `gen_ai` Bedrock spans since 11.13.0 (2026-11-16) | channel injection on smithy |
| eve | `eveInstrumentation`, `eveIntegration`, `eveConversationHook` | 11.0.0 (2026-09-23); commit `ce49d5b88c` (2026-09-21) | opt-in | Built on `ai:telemetry`. The trace policy asking for full content came in 11.13.0 (2026-11-16, [#26150](https://github.com/getsentry/sentry-javascript/pull/26150)); content needs eve ≥ 1.0.0-rc.10. |
| Cloudflare Workers AI | `env.AI` wrapped automatically (`instrumentEnv.ts:94-97`); `instrumentWorkersAiClient` from `@sentry/cloudflare` | env wrapping since `@sentry/cloudflare` 10.67.0 (2026-07-20); export since 11.0.0 | yes, on Cloudflare | client wrapping |
| Cloudflare Agents | `instrumentAgentWithSentry` (`cloudflare/src/durableobject.ts:483`) | `@sentry/cloudflare` 10.69.0 (2026-07-29) | opt-in | RPC spans, agent name and conversation id. **No** `invoke_agent`. |

**Claim "without the preload or a bundler hook it silently records nothing" — CORRECTED.**
- **Wrong entry point.** `@sentry/node/orchestrion` is not a package export. The preload is `node --import @sentry/node/import` (`packages/node/package.json:30`, exported since 8.0.0 on 2024-05-13; `MIGRATION.md:1654`).
- **Stale comments.** Three JSDoc comments still say `/orchestrion` (`orchestrion/bundler/{esbuild,rollup,vite}.ts`). They came with commit `7df324e4c7` (2026-06-18), released 10.59.0 (2026-06-19).
- **`Sentry.init()` registers the runtime hook itself.** The `NodeClient` constructor calls `registerDiagnosticsChannelInjection()` (`node/src/sdk/client.ts:93-106`). Commit `9428d80d4e` (2026-09-10, [#24293](https://github.com/getsentry/sentry-javascript/pull/24293)), released 11.0.0 (2026-09-23).
- **So the real rule is: a module is instrumented only if it loads after `init`.**
  - `node --import ./instrument.mjs app.mjs` is enough.
  - The failure case is ESM where `import 'openai'` sits next to `Sentry.init()` in the same file. This is inferred from the mechanism, not from a test.
- **How the silent failure happens.**
  - Subscriptions wait for an `orchestrion.module-injected` event (`orchestrion/instrumentation.ts:110-144`). Commit `b3f1e58c8b` (2026-08-07), released 11.0.0.
  - The hook emits that event only when it transforms a module (`register.ts:179-201`).
  - A module loaded earlier never fires it, so the integration never subscribes. The only log line is `debug`-only.

## 2. OpenAI Agents SDK / Claude Agent SDK — NOT FOUND (as of develop 2026-12-05)
- No code on develop references either package.
- Open issues: [#16963](https://github.com/getsentry/sentry-javascript/issues/16963) (`@openai/agents`, opened 2025-07-11) and [#19273](https://github.com/getsentry/sentry-javascript/issues/19273) (`@anthropic-ai/claude-agent-sdk`, opened 2026-02-11).
- [PR #17844](https://github.com/getsentry/sentry-javascript/pull/17844) (Claude Agent SDK) was opened 2025-10-01 and closed without merging on 2026-02-04.

## 3. Setting `gen_ai.agent.name` — CORRECTED (no dedicated API)
- **No `setAgentName` or similar exists** (as of 2026-12-05).
- **Workaround:** the `onSpanStart(span, call)` / `onSpanEnd` hooks on the integration options (`ai/core/span-hooks.ts:19-30`). Commit `94d7b539d5` (2026-11-18, [#26586](https://github.com/getsentry/sentry-javascript/pull/26586)), released **11.15.0 (2026-11-19)**.
- **Vercel AI:** `functionId` becomes `gen_ai.function_id` and the span name `invoke_agent <functionId>`, not `gen_ai.agent.name` (`vercel-ai-dc-subscriber.ts:680-691`). Same behavior on the `ai` ≥ 7 path since 10.62.0 (2026-06-26).
- **Integrations that set `gen_ai.agent.name`:**

| Integration | Source of the value | Since |
|---|---|---|
| LangGraph | `compile({name})` / `createReactAgent({name})` | 10.26.0 (2025-11-19) |
| LangChain | `metadata.lc_agent_name` | with LangGraph |
| Mastra | `entityName ?? entityId` | 11.0.0 |
| TanStack | `ctx.subagentName` | 11.21.0 (2026-11-30) |
| Flue | `ctx.agentName` | 11.0.0 |
| Mistral | `agentId` | 11.0.0 |
| Cloudflare Agents | the Agent class name | `@sentry/cloudflare` 10.69.0 (2026-07-29) |

## 4. Conversation id — VERIFIED that the API exists; does NOT reach logs or errors
- **API:** `Sentry.setConversationId()` (`core/src/exports.ts:163-165`). Commit `c5e3249496` (2026-01-23, [#18909](https://github.com/getsentry/sentry-javascript/pull/18909)), released **10.37.0 (2026-01-27)**.
- **`conversationIdIntegration`** has been a default in Node since 10.37.0 (then in `node-core`).
  - It stamps the id only on `gen_ai.*` and Vercel AI `ai.*` spans (`core/src/integrations/conversationId.ts:15-33`).
  - The `gen_ai.*`-only filter came in commit `7284606c1b` (2026-04-14, [#20274](https://github.com/getsentry/sentry-javascript/pull/20274)), released 10.49.0 (2026-04-16).
- **Logs and errors: no.** Nothing else reads the scope value (as of 2026-12-05).
- **How integrations derive it:**

| Integration | Source | Since |
|---|---|---|
| OpenAI | the `conversation` param | 10.33.0 (2026-01-12) |
| LangChain / LangGraph | metadata key `thread_id`, then `session_id`, then `sessionId` | commit `40ad4ca598` (2026-10-06), released 11.5.0 (2026-10-07) |
| Anthropic SessionToolRunner | `sessionId` | 11.12.0 (2026-11-10) |
| eve | the session id | 11.0.0; set on `model.started` since [#25809](https://github.com/getsentry/sentry-javascript/pull/25809) |
| Cloudflare Agents | an id generated once per Agent instance | `@sentry/cloudflare` 10.69.0 |
| Vercel AI | `providerOptions.openai.conversation` | Vercel AI's channel path |
| Mastra / TanStack / pi-durable / Flue | their own thread or session ids | each integration's first release above |

## 5. `gen_ai.handoff` — NOT FOUND (as of develop 2026-12-05)

## 6. Hand-rolled tool loop on a raw client — VERIFIED: chat spans only; no helper API (as of 2026-12-05)
- **OpenAI:** only `responses`, `chat.completions`, `embeddings`, `conversations` and `decisions.create` are instrumented (`ai/openai/constants.ts:8-17`). `decisions.create` was added in 11.8.0 (2026-10-15).
- **Anthropic:**
  - `toolRunner()` gets `execute_tool` spans. Commit `fe5b9527c2` (2026-10-27, [#25554](https://github.com/getsentry/sentry-javascript/pull/25554)), released 11.10.0 (2026-10-28).
  - The `SessionToolRunner` gets one `invoke_agent` around them. Commit `9d0f9c36eb` (2026-11-05, [#25995](https://github.com/getsentry/sentry-javascript/pull/25995)), released 11.12.0 (2026-11-10).
- **No exported helper** makes `invoke_agent` or `execute_tool` spans. Use `Sentry.startSpan({ op: 'gen_ai.invoke_agent' | 'gen_ai.execute_tool', … })`.

## 7. MCP — VERIFIED server side; NOT FOUND client side
- **Server, manual:** `wrapMcpServerWithSentry`, since 9.15.0 (2025-04-29).
- **Server, automatic:** `mcpServerIntegration`, since 11.1.0 (2026-09-28).
- **Ops:** `mcp.server` and `mcp.notification.*` (`mcp-server/spans.ts:55-68`). They have used the convention constant since 11.0.0.
- **Content gating:** `dataCollection.mcp`, since 11.9.0 (2026-10-23; commit `d250a38d2d` from 2026-10-21).
- **Client side:** no MCP client tracing (as of 2026-12-05).
- **`@sentry/mcp` feedback tools:** `addFeedbackTool` and related have been released since 11.22.0 (2026-12-01). `mcpFeedbackIntegration` was merged 2026-12-04 ([#27145](https://github.com/getsentry/sentry-javascript/pull/27145)) and is **not released**.

## 8. `dataCollection` — CLAIM REFUTED for v11, TRUE for 10.54.0–10.78.0
- **v11 (11.0.0 onward, 2026-09-23):** `resolveDataCollectionOptions.ts:8-21, 49-74` merges each field with all-on DEFAULTS whether or not `dataCollection` is passed. So passing a key flips nothing; the defaults are already all-on.
  - The `sendDefaultPii` bridge was removed in commit `03df3fb5b3` (2026-08-04, [#22918](https://github.com/getsentry/sentry-javascript/pull/22918)), released 11.0.0.
  - File last changed: `d250a38d2d` (2026-10-21), which added `mcp`.
- **v10.54.0 (2026-05-26) through 10.78.0 (2026-10-28):** the claim **was true**. The code (`10.78.0:packages/core/src/utils/data-collection/resolveDataCollectionOptions.ts`) was:
  ```ts
  const base = options.dataCollection != null ? DEFAULTS : defaultPiiToCollectionOptions(options.sendDefaultPii);
  ```
  So passing any `dataCollection` object switched the base for every unlisted category from the `sendDefaultPii` mapping (restrictive by default) to all-on DEFAULTS. Added in commit `f8873a7e36` (2026-05-20, [#20989](https://github.com/getsentry/sentry-javascript/pull/20989)).
- **Precedence** (11.x): integration `recordInputs`/`recordOutputs`, then `dataCollection.genAI`, then `true` (`ai/core/utils.ts:98-121`). Per-call function values for `recordInputs`/`recordOutputs` came in 11.15.0 (2026-11-19). Vercel AI also honors the per-call `experimental_telemetry` flags (`vercel-ai-dc-subscriber.ts:1055-1083`).
- **Env vars:** none for `dataCollection` or genAI recording (as of 2026-12-05).

## 9. `traceLifecycle` — VERIFIED `'stream'` is the default since 11.0.0; flush needed only for some exits
- **Default `'stream'`:** `node/src/sdk/index.ts:285-297`. Commit `36ad83e9a4` (2026-07-28, [#22642](https://github.com/getsentry/sentry-javascript/pull/22642)), released **11.0.0 (2026-09-23)**. Before that, 10.x defaulted to `'static'` transactions.
- **Natural exit:** a `beforeExit` drain of the span buffer (`node/src/sdk/client.ts:62-77`). Commit `8496ec157c` (2026-10-23, [#25539](https://github.com/getsentry/sentry-javascript/pull/25539)), released **11.10.0 (2026-10-28)**.
  - On 11.10.0+, a CLI that ends on its own needs no `Sentry.flush()`.
  - On **11.0.0–11.9.x**, streamed spans could be dropped on a natural exit unless you call `await Sentry.flush()`.
- **Always needs `await Sentry.flush()`:** `process.exit()`, signals, or a root span still open at exit.

## 10. Test infrastructure and Spotlight — VERIFIED
- **`createRunner`:** commit `98979d8064` (2024-01-11, [#10117](https://github.com/getsentry/sentry-javascript/pull/10117)), together with `loggingTransport` (stdout JSON lines).
- **`collectStreamedSpansUntilSegment`:** commit `5c7550191f` (2026-10-07, [#25131](https://github.com/getsentry/sentry-javascript/pull/25131)), in the 11.6.0 tree (2026-10-08).
- **`createBasicSentryServer`** (`dev-packages/test-utils/src/server.ts:12-41`): commit `fccc60feb8` (2025-07-29, [#16848](https://github.com/getsentry/sentry-javascript/pull/16848)). It's an Express server that takes `POST /api/:id/envelope/`.
- These are internal, unpublished test packages, so they have commit dates only.
- **Spotlight:**
  - Forwards every envelope from `beforeEnvelope` to `http://localhost:8969/stream`. That has been in place since 8.0.0 (2024-05-13); the file was last changed 2026-07-24 (`4f03438021`).
  - `SENTRY_SPOTLIGHT=1|url` has been read since 10.39.0 (2026-02-12).
  - Works without a DSN (`core/src/client.ts:474-484, 1270-1273`, as of 2026-12-05).
  - Not checked: whether Spotlight renders streamed-span envelope items.

## 11. Span ops in code — VERIFIED (as of develop 2026-12-05)
- `gen_ai.invoke_agent`, `gen_ai.execute_tool`, `gen_ai.chat`, `gen_ai.generate_content`, `gen_ai.embeddings`, `gen_ai.decide` and `gen_ai.extract` exist. The op constants came from `@sentry/conventions` in commit `78bcb9b0d0` (2026-08-31), released 11.0.0.
- `gen_ai.rerank` exists but is deprecated. The "product doesn't support rerank" comment came in commit `1d354fd322` (2026-11-10), released 11.12.0.
- **Vercel AI's model-call span is `gen_ai.generate_content`, not `gen_ai.chat`**, on the `ai` ≥ 7 path since 10.62.0 (2026-06-26).
- `gen_ai.decide`: OpenAI since 11.8.0.
- `gen_ai.handoff` and a `generate_object` op: **not found**.

## 12. Token double counting — VERIFIED: no SDK guard (as of 2026-12-05)
- **The repo's rule:** "Never roll child token usage up onto parent spans. Tree totals are computed product-side." (`.agents/skills/add-ai-integration/SKILL.md:51`). Commit `92d3a99da6` (2026-09-10).
- **Three integrations break it:**
  - **Vercel AI** puts the sum of all steps on `invoke_agent` (`operationUsage`, `vercel-ai-dc-subscriber.ts:946-959`). Commit `901cf40042` (2026-11-26, [#26904](https://github.com/getsentry/sentry-javascript/pull/26904)), released **11.20.0 (2026-11-27)**. It also removes cost from the parent: commit `28d29b8671` (2026-11-17), released 11.14.0.
  - **LangGraph** sums message usage onto `invoke_agent` (`langgraph/utils.ts:311-337`). Commit `f9e714fa24` (2025-11-17), released **10.26.0 (2025-11-19)**.
  - **Mastra** has `_rollUpToParentAgent` (`mastra/index.ts:286-302`). Commit `98330dec31` (2026-09-07), released **11.0.0**.
- **Duplicate-span guard (not a token guard):** `_INTERNAL_skipAiProviderWrapping`, since 10.26.0.
- **If you sum tokens yourself:** count only model-call spans, not `invoke_agent`.
