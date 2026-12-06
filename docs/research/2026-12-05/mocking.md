# Fake model answers for CI: Vercel, OpenRouter, or our own recorder

> **Superseded on 2026-12-05.** The owner pointed to [vercel-labs/emulate](https://github.com/vercel-labs/emulate), which this report did not cover. The PRD now uses emulate instead of a recorder; see [`emulate.md`](emulate.md). The findings on AI Gateway, eve `mockModel()`, `ai/test` and OpenRouter caching below still hold.

Researched 2026-12-05. **VERIFIED** means I read the doc page, the source code or the live API myself on 2026-12-05. **REPORTED** means a secondary source says so and I did not confirm it.

## Answer

1. **Vercel AI Gateway cannot mock responses.** No mock, test or replay mode exists, and it does not cache responses. Its own docs say: "AI Gateway doesn't cache responses… there's no stored response to return" ([automatic-caching](https://vercel.com/docs/ai-gateway/models-and-providers/automatic-caching#cache-responses-in-your-application), VERIFIED). How I checked:
   - The full Vercel docs dump ([llms-full.txt](https://vercel.com/docs/llms-full.txt), 13.5 MB) never uses "mock" for a model.
   - None of the 100 entries in the [changelog feed](https://vercel.com/atom) (2026-11-09 to 2026-12-04) announces a mock feature.
   - None of the 531 models in the live list at `https://ai-gateway.vercel.sh/v1/models` is a mock or echo model.
2. **What the owner probably saw** is one of three Vercel things. All of them make up canned answers. None of them records real ones.
   - **eve `mockModel()`** from `eve/evals`. The [eve 1.0 launch post](https://vercel.com/blog/eve-is-now-generally-available) (2026-11-17) used it for its benchmark.
   - **AI SDK `ai/test` mock models.**
   - **Vercel Sandbox firewall "direct responses"**, which return fixed HTTP replies.

   The first two are JavaScript only. They replace the model object in code, so they skip the HTTP client and the provider SDK. The Sandbox one works for any language, but it returns one fixed body per rule and only inside a Vercel Sandbox.
3. **The closest real "mock to save spend" over HTTP is OpenRouter Response Caching** (changelog 2026-04-25, [announcement](https://openrouter.ai/blog/announcements/response-caching/) 2026-04-30). It cannot replace cassettes (saved recordings of real model replies):
   - A cache hit reports **all token counts as 0**, so our "tokens > 0" check fails.
   - Entries live at most 24 hours.
   - The cache needs network and an API key.
4. **Recommendation:** use the **record/replay proxy we planned for all CI**, and **real OpenRouter for demos and for recording cassettes**. Use eve or AI SDK mocks only for JS unit tests that make no Sentry contract claim. Do not use OpenRouter free models in CI. Do not send `X-OpenRouter-Cache` while recording, or you will record zeroed usage. Reasons are in Part 3.

---

## Part 1: The Vercel candidates

### 1a. AI Gateway: no mock, no response cache (VERIFIED 2026-12-05)

| Question | Finding |
|---|---|
| Mock, test or "simulated" mode? | None, in docs, changelog or model list. |
| Response cache? | No. "AI Gateway doesn't cache responses." Vercel's advice is to cache in your own app, with an AI SDK middleware or a Python dict ([automatic-caching](https://vercel.com/docs/ai-gateway/models-and-providers/automatic-caching)). |
| `caching: 'auto'` | This is provider **prompt** caching (cache markers for Anthropic and others). It "does not cache a complete AI response" ([vercel:ai-gateway skill](https://vercel.com/docs/ai-gateway/models-and-providers/automatic-caching)). |
| Virtual models (`vmc/<slug>`) | Saved server-side routing and options for a real base model. A virtual model is "configuration, not a second inference request". It cannot return canned text ([virtual-models](https://vercel.com/docs/ai-gateway/models-and-providers/virtual-models)). |
| "Evaluation models" | Renamed **decision models**: typed questions in, probabilities out. Real paid inference, not mocks ([decision](https://vercel.com/docs/ai-gateway/modalities/decision)). |
| Free things that cut spend | A monthly free-tier credit for a subset of models, with lower rate limits ([pricing](https://vercel.com/docs/ai-gateway/pricing)). The live list has 6 language models priced at $0 (`nvidia/nemotron-3.5-lightning-free`, `stealth/tinsel-alpha`, `stealth/glyph-cluster`, `recursive/flint-v1.1`, `reflection/beam-contributor`, `scaledown/toolcall`). These are real models, so their output is not deterministic. |
| Failed requests | "You aren't billed for requests that fail, are cancelled, or expire" (AI Gateway docs). |

### 1b. eve `mockModel()` (VERIFIED from source and docs)

- **What:** `import { mockModel } from "eve/evals"`. It wraps AI SDK `MockLanguageModelV4` ([source](https://github.com/vercel/eve/blob/main/packages/eve/src/evals/mock-model.ts), [docs](https://github.com/vercel/eve/blob/main/docs/evals/index.mdx)).
- **Added:** 2026-06-26 in [vercel/eve#342](https://github.com/vercel/eve/pull/342) ("evals - add deterministic mock models"). Shown in the eve 1.0 blog on 2026-11-17. The latest release is eve 1.9.0 (2026-12-04).
- **How to turn it on:** set `model: mockModel(...)` in the agent definition. The eve docs say "use `mockModel` in a separate test agent". eve's own e2e suite switches to it with `EVE_E2E_MODEL=mock` ([e2e/README.md](https://github.com/vercel/eve/blob/main/e2e/README.md)).
- **Tool calls:** yes, scripted. A responder returns `{ text, toolCalls, usage }` and can look at earlier `toolResults`, so tools run in a fixed order.
- **Streaming:** yes, it "supports streamed and non-streamed replies".
- **Token usage:** always > 0. If you give no counts it estimates `max(1, ceil(chars/4))` (`mock-model.ts:412`). You can also set exact counts.
- **Identity:** the provider is `eve-mock` and the model is `model` unless overridden. A trace would show a fake model name.
- **Languages:** JavaScript and TypeScript eve agents only. No HTTP is involved.
- **Price:** free, because no network call is made.
- **Record or replay:** no. You script every reply by hand.

### 1c. AI SDK `ai/test` (VERIFIED, [Testing docs](https://ai-sdk.dev/docs/ai-sdk-core/testing))

- **What it provides:** `MockLanguageModelV4`, `MockEmbeddingModelV4`, `mockId`, `mockValues`, `simulateReadableStream`, `Experimental_DecisionMockModelV4` and `Experimental_ExtractionMockModelV4` (from the decision and extraction docs).
- **How it works:** you pass `content`, `finishReason` and `usage` by hand. `simulateReadableStream` replays saved stream parts with delays you choose.
- **Recording:** the [AI SDK caching recipe](https://ai-sdk.dev/docs/advanced/caching) shows a middleware that saves the real response, or the stream parts, and replays them. That is record/replay, but it happens inside the AI SDK, below the provider HTTP layer, and only for JS.
- **Languages:** JavaScript only. Python's AI SDK was not checked for an equivalent.
- **Related package:** `@ai-sdk/test-server` (2.0.4) exists in [vercel/ai/packages](https://github.com/vercel/ai/tree/main/packages/test-server). It is an internal helper for the SDK's own provider tests and has no README.

### 1d. Vercel Sandbox firewall direct responses (VERIFIED)

- **What:** network-policy rules that answer a matched request "from the network proxy without contacting the destination" ([firewall docs](https://vercel.com/docs/sandbox/concepts/firewall#direct-responses)).
- **Added:** response rules were added to the SDK on 2026-09-21 ([vercel/sandbox#328](https://github.com/vercel/sandbox/pull/328)). Forwarding to your own proxy (`forwardURL`) shipped 2026-05-11 ([changelog](https://vercel.com/changelog/vercel-sandbox-firewall-now-supports-request-proxying-and-filtering)).
- **What a rule can return:** a status code (200 to 599), headers, and one string body. The proxy manages `transfer-encoding` and `content-length`. One fixed body per rule cannot play back a multi-turn agent conversation.
- **Languages:** any language works, but only for code running inside a Vercel Sandbox microVM.
- **Price:** Sandbox compute is billed. The faked call itself costs nothing.
- **Record or replay:** no. A `forwardURL` could send model traffic to a recorder like ours, but that just runs our proxy remotely.

### Summary against the questions asked

| | AI Gateway | eve `mockModel` | AI SDK `ai/test` | Sandbox direct response |
|---|---|---|---|---|
| Mocks? | No | Yes | Yes | Fixed HTTP reply |
| Launch | n/a | 2026-06-26 | v3.4 (2024); V4 classes now | 2026-09-21 |
| Turned on by | n/a | Code (`model:`) | Code (`model:`) | Sandbox network policy |
| APIs covered | n/a | AI SDK language model | Language, embedding, decision, extraction | Any HTTP |
| Any language over HTTP | n/a | No (JS) | No (JS) | Yes, inside a Sandbox only |
| Streams | n/a | Yes | Yes (`simulateReadableStream`) | Single body only |
| Token usage | n/a | Estimated, always ≥ 1 | Whatever you write | Whatever you write |
| Mocked call free | n/a | Yes | Yes | Yes, plus Sandbox compute |
| Records real responses | n/a | No | Only via your own middleware | No |

---

## Part 2: OpenRouter facts (docs read 2026-12-05; [llms-full.txt](https://openrouter.ai/docs/llms-full.txt) and the live API)

| Topic | Finding | Status |
|---|---|---|
| OpenAI-compatible base URL | `https://openrouter.ai/api/v1` (`/chat/completions`, `/responses`, `/completions`) | VERIFIED |
| Anthropic Messages | `POST https://openrouter.ai/api/v1/messages`. Anthropic SDKs use base URL `https://openrouter.ai/api`, and the SDK appends `/v1/messages` ([Claude Code guide](https://openrouter.ai/docs/cookbook/coding-agents/claude-code-integration), [Agent SDK guide](https://openrouter.ai/docs/guides/community/anthropic-agent-sdk)). In the live model list, **all 382 text models** include `/api/v1/messages` in `endpoints`, not only Claude. Streams end at `message_stop` with no `[DONE]`. | VERIFIED. anthropic-sdk-go with `option.WithBaseURL("https://openrouter.ai/api")` follows from this but was not run. |
| Responses API | `POST /api/v1/responses`. All 382 text models list it. It also has a WebSocket transport. | VERIFIED |
| Embeddings | `POST /api/v1/embeddings`. `GET /api/v1/embeddings/models` returns **43** models, including `openai/text-embedding-3-large`, `openai/text-embedding-ada-002`, `google/gemini-embedding-001/2`, `cohere/embed-v4`, `mistralai/mistral-embed-2312`, voyage-4 family, and free `nvidia/nemotron-3.5-embed-1b:free` / `-8b:free`. | VERIFIED |
| Decision models | OpenRouter's own **Decisions API** at `POST /api/alpha/decisions`, with question types `noul`, `choice`, `score` and `box`. "As of October 16, 2026, there are 22 decision models from 13 makers", including `openai/gpt-6-luna-decisions`, `google/gemini-decision-1`, `typesafe/jev-1.14` and `cloudflare/clef*` ([decisions](https://openrouter.ai/docs/guides/features/decisions), [jev](https://openrouter.ai/docs/guides/community/jev)). A TypeSafe-compatible alias is `POST /api/v1/systemone` (added to the API changelog 2026-09-20); TypeSafe SDKs use base URL `https://openrouter.ai/api`. | VERIFIED |
| OpenAI `decisions.create` against OpenRouter | **Not supported.** The docs and API reference have no OpenAI-shaped `/api/v1/decisions` route. Only `alpha/decisions` and `systemone` exist. An OpenAI SDK pointed at OpenRouter cannot call `decisions.create`. The same goes for Google GenAI `decisions.create`. These are the calls Sentry turns into `gen_ai.decide` spans. | VERIFIED (absence, from the full docs and the endpoint list) |
| Privacy routing | `provider.data_collection: "deny"` excludes providers that may store data. `provider.zdr: true` routes only to ZDR endpoints. Safety Retention endpoints are also allowed unless account settings say "ZDR only" ([provider-selection](https://openrouter.ai/docs/guides/routing/provider-selection), [zdr](https://openrouter.ai/docs/guides/features/zdr)). OpenRouter screens all traffic for CSAM, ZDR included (planned from 2026-10-27). | VERIFIED |
| Usage in responses | Always included, with no parameters needed. On Chat Completions, `stream_options.include_usage` and `usage.include` are "deprecated and have no effect". Every stream ends with a usage chunk before `[DONE]`. That chunk has one choice, not OpenAI's empty `choices`, so `finish_reason` appears twice. Responses puts usage in `response.completed`, and Messages puts it in `message_delta` ([usage-accounting](https://openrouter.ai/docs/cookbook/administration/usage-accounting), [streaming](https://openrouter.ai/docs/api_reference/streaming)). | VERIFIED |
| Free models | The `:free` suffix and the `openrouter/free` router, which picks **a random free model**. The live list has 12 `:free` text models, all supporting `tools` (for example `google/gemma-4-31b-it:free`, `nvidia/nemotron-3.5-lightning:free`). Limits are 20 requests/min, and 50/day if under 10 credits were ever bought, 1000/day otherwise. Some free endpoints "train on request data" (there is a guardrail field `enable_free_model_training`), so `data_collection: "deny"` can remove them. A `:free` model in a fallback list can fall back to a paid model, which is billed. | VERIFIED |
| Mock mode | None found. | VERIFIED (absence) |
| Response caching | `X-OpenRouter-Cache: true` per request, or `cache_enabled` on a preset. Works on `/chat/completions`, `/responses`, `/messages` and `/embeddings`, streamed and not. "Responses containing tool calls are cached normally." Streamed hits are replayed through the same streaming pipeline. The key is API key + model + endpoint + stream mode + SHA-256 of the body. TTL is 1 to 86400 s, default 300, and entries can be evicted early. **Hits are free, and "all billable usage counters are reported as `0`".** It is off under account-level ZDR. Launched 2026-04-25 (changelog) and 2026-04-30 (blog), labelled beta ([response-caching](https://openrouter.ai/docs/guides/features/response-caching)). | VERIFIED (docs); launch dates REPORTED from search results |

**Vercel AI Gateway and decision APIs (VERIFIED, [decision modality](https://vercel.com/docs/ai-gateway/modalities/decision)):**
- **Supported surfaces:**
  - OpenAI-compatible `POST https://ai-gateway.vercel.sh/v1/decisions`, so the OpenAI SDK's `decisions.create` works with base URL `https://ai-gateway.vercel.sh/v1`.
  - The deprecated `POST /v1/evaluate`.
  - A TypeSafe-compatible `/typesafe/v1/systemone`.
  - AI SDK `experimental_decide` (needs `ai` 7.0.128 or later).
- **Not supported:** decisions through Chat Completions, Responses, or the Anthropic- and Cohere-compatible endpoints. The docs do not mention Google GenAI's decisions shape.
- **Models:** the live list has 27 decision models (type `evaluation`), including `openai/gpt-6-luna-decisions`, `google/gemini-decision-1` and `typesafe-ai/jev`.
- **What this means for the PRD:** Vercel AI Gateway is a one-key way to run an **OpenAI-SDK** decision cell. OpenRouter cannot serve that SDK call.

---

## Part 3: Comparison for our CI and demos

Options compared:
- **(a)** our record/replay proxy behind `MODEL_BASE_URL`
- **(b)** the Vercel mocks from Part 1 (eve, AI SDK, Sandbox)
- **(c)** OpenRouter free models
- **(d)** AI SDK mock models

OpenRouter response caching is added as **(e)**, because it is the only "free repeat" that works over HTTP.

| Criterion | (a) Own recorder | (b) eve `mockModel` / Sandbox reply | (c) OpenRouter `:free` | (d) AI SDK `ai/test` | (e) OpenRouter cache |
|---|---|---|---|---|---|
| All 6 languages with only a base-URL change | **Yes.** It sits in front of `MODEL_BASE_URL`. | No: eve is JS-only and changes code. Sandbox needs every cell to run in a Sandbox. | Yes (model id change) | No (JS, code change) | Yes (header) |
| Real SDK, framework and HTTP code paths run | **Yes**, including SSE parsing and provider SDK instrumentation | No: the provider SDK and HTTP are skipped, so Sentry's OpenAI/Anthropic/LangChain integrations never fire | Yes | No | Yes |
| Realistic token usage | **Yes**, recorded from the real response | Estimated or scripted | Yes | Scripted | **No: hits report 0**, so our check fails |
| Tool calls in a predictable order | **Yes**, the recording fixes the order | Yes, scripted | **No**: real and often weak models; `openrouter/free` picks one at random | Yes, scripted | Only while the entry lives |
| Deterministic for CI | **Yes** (per-cell `volatile` fields handle ids and timestamps) | Yes | No | Yes | No: 24 h max TTL, eviction, needs network and key |
| Cost in CI | $0 | $0 | $0, but 50 or 1000 requests/day | $0 | $0 on hit, full price on miss |
| Model name in traces | Real (e.g. `anthropic/claude-…`) | `eve-mock/model` | Real but odd | `mock-model-id` | Real |
| Real traces in Sentry for demos | Replay produces real-looking traces. Demos should still run live. | Fake model and usage | Real, but poor quality and slow | Fake | Fine for the first call; later calls show 0 tokens |
| Works offline / forks without secrets | **Yes** | Yes | No | Yes | No |

### Recommendation

1. **CI: our recorder, in replay mode, for every cell.**
   - It is the only option that meets every requirement: all six languages, the real SDK and framework, real token counts, and a fixed tool order.
   - It also matches the PRD rule "Record and replay, not mocks" (`~/.t3/worktrees/sentry-agent-tracing-examples/examples-system-prd-7e5ee52675a44ce5/docs/examples-prd.md`, section 3).
   - Nothing found on 2026-12-05 replaces it.
2. **Recording and demos: real OpenRouter** (`https://openrouter.ai/api/v1`, or `https://openrouter.ai/api` for Anthropic SDKs).
   - Send `provider: { data_collection: "deny" }` and, if wanted, `zdr: true`.
   - Pin `temperature: 0` and a `seed` where the model supports them, so re-recordings stay close.
3. **Recorder details these findings add:**
   - Never forward `X-OpenRouter-Cache: true` while recording. A hit would be stored with zero usage. Either strip the header or set `X-OpenRouter-Cache: false`.
   - Store SSE responses as raw frames. OpenRouter's usage chunk and its doubled `finish_reason` are part of what the SDKs parse.
   - Match requests on the normalized body (see the PRD's `volatile` fields). OpenRouter returns a new `gen-…` id each time, so ids cannot be used to match.
4. **Decision cells:**
   - OpenRouter covers the TypeSafe SDK (`/api/v1/systemone`) and plain HTTP (`/api/alpha/decisions`).
   - It does **not** cover OpenAI's or Google's `decisions.create`.
   - For an OpenAI-SDK decision cell, either call OpenAI directly (as the PRD already allows) or use Vercel AI Gateway `/v1/decisions` with one gateway key. Both sit behind the same recorder.
5. **Where Vercel mocks still fit:** fast unit tests inside a JS cell, such as eve agent logic with `mockModel` or AI SDK logic with `MockLanguageModelV4`. Keep them out of the Sentry contract checks, because they skip the code paths those checks exist to prove.
6. **Free models:** fine for a contributor's first local run without credits. Not for CI or polished demos, because they are random, rate-limited, and some train on data.

## Sources (all read 2026-12-05 unless dated)

- Vercel: [llms-full.txt](https://vercel.com/docs/llms-full.txt); [automatic-caching](https://vercel.com/docs/ai-gateway/models-and-providers/automatic-caching); [virtual-models](https://vercel.com/docs/ai-gateway/models-and-providers/virtual-models); [decision](https://vercel.com/docs/ai-gateway/modalities/decision); [pricing](https://vercel.com/docs/ai-gateway/pricing); [Sandbox firewall](https://vercel.com/docs/sandbox/concepts/firewall); [changelog feed](https://vercel.com/atom); [eve 1.0 blog](https://vercel.com/blog/eve-is-now-generally-available) (2026-11-17); [agent evals blog](https://vercel.com/blog/agent-evals) (2026-11-16); live `https://ai-gateway.vercel.sh/v1/models`.
- eve: [mock-model.ts](https://github.com/vercel/eve/blob/main/packages/eve/src/evals/mock-model.ts); [docs/evals/index.mdx](https://github.com/vercel/eve/blob/main/docs/evals/index.mdx); [vercel/eve#342](https://github.com/vercel/eve/pull/342) (2026-06-26).
- AI SDK: [Testing](https://ai-sdk.dev/docs/ai-sdk-core/testing); [Caching](https://ai-sdk.dev/docs/advanced/caching).
- Sandbox SDK: [vercel/sandbox#328](https://github.com/vercel/sandbox/pull/328) (2026-09-21); [request proxying changelog](https://vercel.com/changelog/vercel-sandbox-firewall-now-supports-request-proxying-and-filtering) (2026-05-11).
- OpenRouter: [llms-full.txt](https://openrouter.ai/docs/llms-full.txt); [response-caching](https://openrouter.ai/docs/guides/features/response-caching); [announcement](https://openrouter.ai/blog/announcements/response-caching/) (2026-04-30, REPORTED); [decisions](https://openrouter.ai/docs/guides/features/decisions); [jev](https://openrouter.ai/docs/guides/community/jev); [provider-selection](https://openrouter.ai/docs/guides/routing/provider-selection); [zdr](https://openrouter.ai/docs/guides/features/zdr); [usage-accounting](https://openrouter.ai/docs/cookbook/administration/usage-accounting); [streaming](https://openrouter.ai/docs/api_reference/streaming); [free variant](https://openrouter.ai/docs/guides/routing/model-variants/free); [free router](https://openrouter.ai/docs/guides/routing/routers/free-router); live `https://openrouter.ai/api/v1/models` and `/api/v1/embeddings/models`.

## Needed from you and why

**Decision:** which Vercel feature did the owner mean? Only they know what they saw.

- **Why it matters:** AI Gateway itself has no mock or response cache as of 2026-12-05. The candidates are eve `mockModel()` (2026-06-26, JS only), AI SDK `ai/test` mocks (JS only), and Sandbox firewall direct responses (2026-09-21, fixed HTTP replies inside a Sandbox).
- **Why none of them changes the plan:** each one makes up answers instead of recording real ones, and none runs the real SDK HTTP path in all six languages.
- **My pick:** keep the record/replay proxy for CI and real OpenRouter for demos and recording. If the owner has a link to something else, send it and I will check it against the same table.
