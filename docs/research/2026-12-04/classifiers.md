# Classifier row: research and draft trace contract

Researched 2026-12-04/05. Every claim carries a date. "Decision model" below means a model that answers typed questions (yes/no, pick one, score) with probabilities instead of text: TypeSafe Jev, OpenAI `gpt-6-luna` via the Decisions API, Google `gemini-decision-1`, Cloudflare Clef.

## Answer first

- **One classifier row is enough.** Build one app with a gate question, a route question and a judge score. The trace shape depends on *how* you classify, not *why*. Gate, route and guardrail all mean "ask a fixed-answer question, then branch".
- **The span to show is `gen_ai.decide`.** Sentry renders it in the Conversations transcript as a decision row (answers, probability bars, confidence). Only decision-model APIs produce it. A plain LLM with structured output (`Output.choice`, instructor, Prism structured) produces an ordinary `gen_ai.chat` span with the label buried in the text.
- **Languages:** JS/TS first (most integrations, all emit `gen_ai.decide`), Laravel second (`laravel/ai` `Classification` is the most idiomatic classifier API anywhere, but Sentry Laravel still emits the deprecated `gen_ai.evaluate`), Python third (only the opt-in TypeSafe integration, and only SDK 3.x emits `decide`).
- **Biggest gap found:** the decide message shape disagrees between conventions and everything else. SDKs and the Sentry UI require a `"type": "evaluation"` key; the conventions JSON schemas merged 2026-11-26 forbid it. Details under Gaps.

---

## Part 1: the space

### How teams build classifiers (2025–2026)

| Kind | What it looks like | Dated sources |
|---|---|---|
| (a) LLM with structured output | Enum / `Literal` output, confidence from logprobs or not at all. AI SDK 6.0.0 (2025-12-22) added `generateText` + `Output.choice`; AI SDK 5 (2025-07-31) used `generateObject({output:'enum'})`. | [AI SDK Output ref](https://ai-sdk.dev/docs/reference/ai-sdk-core/output), [Vercel Academy](https://vercel.com/academy/ai-sdk/text-classification) |
| (a') **Decision models (new in 2026)** | One call, many typed questions, probability per answer, no logprob tricks. TypeSafe Jev / System One API (SDKs on npm 2026-09-12, PyPI 2026-09-09); OpenAI Decisions API `POST /v1/decisions`, `gpt-6-luna`, question types `predicate`/`choice`/`score`, a per-question `refusal` answer, up to 400 questions (public beta 2026-10-06, openai-node 7.30.0); Cloudflare Clef open weights on Workers AI (2026-10-01); Google `decisions.create` / `gemini-decision-1` (2026-11-11, `@google/genai` 3.2.0); AI SDK `experimental_decide` (`ai` 7.0.128, 2026-10-05, renamed from `experimental_evaluate`). | [OpenAI ref](https://developers.openai.com/api/reference/resources/decisions/methods/create/index.md), [Cloudflare changelog](https://developers.cloudflare.com/changelog/post/2026-10-01-clef-workers-ai/), [Google blog](https://blog.google/innovation-and-ai/technology/developers-tools/gemini-decisions-api/), [Vercel decision docs](https://vercel.com/docs/ai-gateway/modalities/decision) |
| (b) Routing / intent in front of agents | OpenAI Agents SDK triage + handoffs (since 2025-03-11); its repo now ships `examples/decisions/model_router.py` (classify, then `agent.clone(model=...)`). semantic-router v1.3.1 (2026-11-27) added a `DecisionRouter`. LangChain `@langchain/typesafe` `modelRouterMiddleware` (npm 2026-09-18). Mastra `workflow.classifier().branch()` (2026-09-28). RouteLLM (last push 2024-08-10) and NotDiamond (last release 2025-11-19) are stale. | [handoffs](https://openai.github.io/openai-agents-python/handoffs/), [openai-agents-python examples/decisions](https://github.com/openai/openai-agents-python/tree/main/examples/decisions), [semantic-router](https://github.com/aurelio-labs/semantic-router), [Mastra blog](https://mastra.ai/blog/introducing-classifiers-with-jev) |
| (c) Guardrail / moderation | OpenAI `omni-moderation-latest` (2024-09-26); gpt-oss-safeguard (2025-10-29); Llama Guard 4 + Prompt Guard 2 (2025-04-29); OpenAI Agents SDK input/output guardrails with tripwire exceptions (its `examples/decisions/classify.py` uses a Decisions `predicate` inside a guardrail); NeMo Guardrails v0.25.0 (2026-11-19); Guardrails AI v0.11.0 (2026-08-14); AI SDK guardrails as `wrapLanguageModel` middleware. | [OpenAI safeguard](https://openai.com/index/introducing-gpt-oss-safeguard/), [Agents SDK guardrails](https://openai.github.io/openai-agents-python/guardrails/), [Meta](https://ai.meta.com/blog/ai-defenders-program-llama-protection-tools) |
| (d) Small fine-tuned / embedding | SetFit v1.2.0 (2026-09-04), GLiClass v0.1.20 (2026-07-21), ModernBERT (2024-12-19), embeddings + scikit-learn 1.9.1 (2026-09-11). Fine-tuned encoders match prompted LLMs at 10–100x lower cost (arXiv 2602.06370, Feb 2026). vLLM Semantic Router uses ModernBERT (2026-03-10). | [setfit](https://github.com/huggingface/setfit), [arXiv](https://arxiv.org/html/2602.06370), [vLLM SR](https://vllm.ai/blog/2026-03-10-v0.2-vllm-sr-athena-release) |
| (e) LLM-as-judge / online scoring | Sampled, asynchronous, cannot block a reply. Decision models' `score` question with an ordered rubric is now pitched for this. | [Langfuse online evals](https://langfuse.com/docs/evaluation/get-started/online.md), [LaunchDarkly guide](https://launchdarkly.com/docs/eu-docs/tutorials/when-to-add-online-evals) |

**Separate examples or one?** One. (a), (b), (c) and (e) differ in what the app does with the answer (block, route, record), not in the trace: each is one span with questions in and answers out, followed by a branch. What does change the trace is the call style: decision model → `gen_ai.decide`; LLM structured output → `gen_ai.chat`. (d) emits no `gen_ai` span at all, so it has nothing Sentry-specific to show; mention it in the README only. A framework-guardrail variant is worth it only for the OpenAI Agents SDK, because the tripwire exception changes how the run ends, and even that can be the gate step of the same app.

### Leading libraries per language (stars and release dates read 2026-12-04 via `gh`)

| Lang | Library | Stars | Latest | Classifier API | Sentry span today |
|---|---|---|---|---|---|
| JS/TS | [vercel/ai](https://github.com/vercel/ai) | 28,376 | `ai` 7.1.1 | `Output.choice` (6.0.0+), `experimental_decide` (7.0.128+) | `gen_ai.decide` for `experimental_decide`; chat/agent spans for `Output.choice` |
| JS/TS | [openai/openai-node](https://github.com/openai/openai-node) | 11,299 | v7.71.0, 2026-12-05 | `zodResponseFormat`; `decisions.create` (7.30.0+) | `gen_ai.decide` for `decisions.create` |
| JS/TS | [typesafe-ai/typesafe-sdk-js](https://github.com/typesafe-ai/typesafe-sdk-js) (`@typesafe-ai/sdk`) | 289 | 0.7.0, 2026-10-14 | `TypeSafeClient.systemOne` | `gen_ai.decide` |
| JS/TS | [mastra-ai/mastra](https://github.com/mastra-ai/mastra) | 30,014 | @mastra/core 1.87.0, 2026-12-03 | `Classifier` | `gen_ai.decide` (scorers dropped) |
| Py | [567-labs/instructor](https://github.com/567-labs/instructor) | 14,167 | v1.18.0, 2026-11-26 | Pydantic `Literal` field | chat span only |
| Py | [pydantic/pydantic-ai](https://github.com/pydantic/pydantic-ai) | 21,545 | — | `Agent(output_type=Literal[...])`; decision backends `typesafe:`, `openai-decisions:`, `google-decisions:`, `cloudflare-decisions:` with its own OTel `decide` span ([docs](https://pydantic.dev/docs/ai/models/decision/)) | Sentry's pydantic-ai integration has no decide mapping (grep of sentry-python origin/master 20004c6, 2026-12-04) |
| Py | [openai/openai-agents-python](https://github.com/openai/openai-agents-python) | 31,052 | v1.0.0-alpha.4, 2026-12-04 | guardrails, handoffs, Decisions recipes | no guardrail or decide spans in sentry-python |
| Py | [typesafe-ai/typesafe-sdk-python](https://github.com/typesafe-ai/typesafe-sdk-python) | 320 | v0.7.6, 2026-11-25 | `system_one` | `gen_ai.decide` on 3.x, `gen_ai.evaluate` on 2.x; opt-in |
| Py | [stanfordnlp/dspy](https://github.com/stanfordnlp/dspy) | 39,377 | 3.5.0, 2026-11-10 | `dspy.Predict` + `Literal` | chat only |
| Py | [dottxt-ai/outlines](https://github.com/dottxt-ai/outlines) | 16,036 | 1.3.3, 2026-08-06 | constrained generation | none |
| Py | [aurelio-labs/semantic-router](https://github.com/aurelio-labs/semantic-router) | 4,061 | v1.3.1, 2026-11-27 | `SemanticRouter`, `DecisionRouter` | none |
| PHP | [laravel/ai](https://github.com/laravel/ai) | 1,298 | v1.5.0, 2026-12-02 | `Classification::of($state)->questions([...])->classify()`; gateways for TypeSafe, OpenAI, Gemini, OpenRouter, OpenAI-compatible; events `Classifying`, `Classified`, `ClassificationFailed`. Classification since v1.0.0 (2026-09-23). | `gen_ai.evaluate` (deprecated op) |
| PHP | [prism-php/prism](https://github.com/prism-php/prism) | 2,431 | v0.103.0, 2026-11-07 | `Prism::structured()` | chat only; no decision support found |
| Go | [openai/openai-go](https://github.com/openai/openai-go) | 3,561 | v4.3.0, 2026-12-05 | JSON-schema format; Decisions API | none (no Go `gen_ai.decide` instrumentation) |
| Go | [firebase/genkit](https://github.com/firebase/genkit) | 6,697 | 1.46.0, 2026-11-30 | `ai.WithOutputType` | — |
| Rust | [0xPlaygrounds/rig](https://github.com/0xPlaygrounds/rig) | 9,388 | v0.47.2, 2026-12-02 | `Extractor<T: JsonSchema>` via a `submit` tool | — |

Go and Rust have no decision-model wrappers. getsentry/sentry-go has no AI integration at all: no file path in its tree on 2026-12-04 mentions gen_ai, OpenAI or Anthropic. So Go and Rust are poor homes for this row.

### What observability vendors show

Most vendors store a classifier or judge result as a **score attached to the span it judges**. A few also give guardrails, evaluators or decisions a span type of their own.

| Vendor | Data model | Own span type? | Source (date) |
|---|---|---|---|
| Langfuse | Score on a trace or observation: `name`, `value`, `dataType` (NUMERIC / CATEGORICAL / BOOLEAN / TEXT), `source` (API / EVAL / ANNOTATION), score configs. Judge runs get their own trace. Decision-model evaluators write one score per question. | Yes: observation types `guardrail` and `evaluator` (no `decision` type yet) | [data model](https://langfuse.com/docs/evaluation/evaluation-methods/data-model) (2026-05-18), [observation types](https://langfuse.com/changelog/2025-08-27-enhanced-observation-types) (2025-08-27), [decision-model evaluators](https://github.com/langfuse/langfuse-docs/blob/main/content/docs/evaluation/evaluation-methods/decision-models.mdx) (2026-11/12) |
| LangSmith | Feedback on a run: `key`, `score`, `value`, `comment`, `feedback_source`. Online evaluators with sampling. A decision-model evaluator (OpenAI or TypeSafe) writes one key per question. | No | [feedback format](https://docs.langchain.com/langsmith/feedback-data-format) (2026-01-16), [decision model evaluator](https://github.com/langchain-ai/docs/blob/main/src/langsmith/decision-model-evaluator.mdx) (2026-12-01) |
| Braintrust | Online scoring rules run scorers (0–1) at span, trace or group scope; the result is written on the matched span. | Partly: score spans with `purpose='scorer'` | [score online](https://docs.braintrust.dev/evaluate/score-online.md) (read 2026-12-04) |
| Arize Phoenix / AX | Span annotations `label`, `score`, `explanation`, `annotator_kind`; AX columns `eval.<name>.label/score/explanation`. | Yes, via OpenInference kinds | [Phoenix evals](https://arize.com/docs/phoenix/tracing/how-to-tracing/feedback-and-annotations/llm-evaluations) (read 2026-12-04) |
| Datadog LLM Obs | `submit_evaluation(label, metric_type score/categorical, value, assessment pass/fail, reasoning)` joined to a span; shown in the span's Evaluations tab. | No | [external evals](https://github.com/DataDog/documentation/blob/master/hugo/content/en/llm_observability/investigate/evaluations/external_evaluations/_index.md) (2026-10-14) |
| W&B Weave | `call.apply_scorer()` stores feedback on the scored call; a guardrail reads `passed` and your code decides whether to block. | The scorer is its own call | [guardrails and monitors](https://docs.coreweave.com/weave/guides/evaluation/guardrails_and_monitors) (read 2026-12-04) |
| OpenAI Agents SDK tracing | `GuardrailSpanData {type:"guardrail", name, triggered}`; no score, label or reason field. | Yes: `guardrail` | [span_data.py](https://github.com/openai/openai-agents-python/blob/main/src/agents/tracing/span_data.py) (2026-11-09) |

OpenInference span kinds include GUARDRAIL (2024-06-25), EVALUATOR (2024-06-26) and **DECISION** (added 2026-10-01 in [Arize-ai/openinference#3825](https://github.com/Arize-ai/openinference/pull/3825), with `decision.system`, `decision.model_name` and `decision.token_count.*`).

**OpenTelemetry GenAI conventions:**
- The `gen_ai.*` definitions moved to [open-telemetry/semantic-conventions-genai](https://github.com/open-telemetry/semantic-conventions-genai). The main repo deprecated them in v1.42.0 (2026-06-12). The new repo's first release is v0.1.0 (2026-11-21).
- **The `gen_ai.evaluation.result` event** was added in [semantic-conventions#2563](https://github.com/open-telemetry/semantic-conventions/pull/2563), merged 2025-08-26 and first released in v1.38.0 (2025-10-29).
  - Its status is still **Development** in v0.1.0.
  - Attributes: `gen_ai.evaluation.name` (required), `gen_ai.evaluation.score.value`, `gen_ai.evaluation.score.label` (low cardinality, for example `pass`/`fail`), `gen_ai.evaluation.explanation`, and `error.type` on failure.
  - The event is parented to the span it evaluates.
- **No evaluate, guardrail, classify or decide operation name is merged.** Two open PRs propose them:
  - [semantic-conventions-genai#596](https://github.com/open-telemetry/semantic-conventions-genai/pull/596), opened 2026-10-13 and updated 2026-11-25, adds a **`decision`** operation and `gen_ai.decision.results` for OpenAI Decisions and Jev.
  - [semantic-conventions-genai#427](https://github.com/open-telemetry/semantic-conventions-genai/pull/427), opened 2026-08-04 and updated 2026-12-02, adds an `apply_guardrail` span and a `gen_ai.guardrail.result` event.

**What the example should learn from vendors:** the common fields everywhere are **name, label, score, explanation**, plus pass/fail (Datadog's `assessment`, the OpenAI Agents SDK's `triggered`). Sentry's decide span carries all of these, but only inside a JSON string.

---

## Part 2: what Sentry has

### sentry-conventions

Working tree `~/src/sentry-conventions`: `1d6ef6053c37ffc67cdbd6c75b99590879eddb7b 2026-11-20` (release 0.35.0). `origin/main` is `f4237c5 2026-12-04` and adds the decide/extract JSON schemas.

- Ops, `model/op/gen_ai.json:54-66`:
  - `gen_ai.decide`: "Decision on a set of typed questions (e.g., boolean, choice, or score) about a shared state by a generative AI model".
  - `gen_ai.extract`: "Extraction of a set of typed fields (e.g., text, date, number, list, or estimate) from a shared state".
  - `gen_ai.evaluate`: same description as decide, `deprecation.replacement: gen_ai.decide`.
- Timeline (PR merge dates from `gh pr view`):
  - [#650](https://github.com/getsentry/sentry-conventions/pull/650) add `gen_ai.evaluate`, merged 2026-10-05, release 0.26.0 (2026-10-06).
  - [#680](https://github.com/getsentry/sentry-conventions/pull/680) `evaluate` as an operation name, 2026-10-09.
  - [#696](https://github.com/getsentry/sentry-conventions/pull/696) **deprecate `gen_ai.evaluate` for `gen_ai.decide`**, merged 2026-10-12, release 0.27.0 (2026-10-12). Reason in the PR body: "Aligning with Vercel AI, that deprecated their experimental evaluate telemetry in favor of decide telemetry."
  - [#728](https://github.com/getsentry/sentry-conventions/pull/728) add experimental `gen_ai.extract`, 2026-10-23, release 0.28.0.
  - [#833](https://github.com/getsentry/sentry-conventions/pull/833) / [#834](https://github.com/getsentry/sentry-conventions/pull/834) JSON schemas for decide input/output, merged 2026-11-26 (on `origin/main`, not in the working tree). Based on `https://api.typesafe.ai/openapi.json`.
- `gen_ai.operation.name` well-known values include `decide`, `evaluate`, `extract` (`model/attributes/gen_ai/gen_ai__operation__name.json`).
- **No dedicated attribute for label, choice, score, confidence or decision.** Grep of `model/attributes` for those words finds only `score.*` (web-vital performance scores) and `flag.evaluation.*` (feature flags). Answers live only inside the `gen_ai.output.messages` JSON string.
- Decide message shapes (`gen_ai__input__messages.json:17`, `gen_ai__output__messages.json:19`, examples quoted verbatim):

  Input:
  ```json
  [{"state": "I cannot log in, and I also want a refund for last month.",
    "questions": {"authIssue": {"type": "noul", "instructions": "Is there a login problem?"},
                  "department": {"type": "choice", "instructions": "Which team should handle this?",
                                 "criteria": {"billing": "Charges and refunds", "technical": "Bugs and outages"}}}}]
  ```
  Output:
  ```json
  [{"answers": {"authIssue": {"type": "noul", "noul": 0.98},
                "department": {"type": "choice", "choice": "billing", "confidence": 0.28,
                               "probabilities": {"billing": 0.64, "technical": 0.36}}}}]
  ```
  Schema (origin/main): question types `NoulQuestion`, `ChoiceQuestion`, `ScoreQuestion`; answers `NoulAnswer{noul}` (probability of yes), `ChoiceAnswer{choice, confidence, probabilities}`, `ScoreAnswer{score, confidence, legend, probabilities}`. `DecideRequest` and `DecideResponse` both set `additionalProperties: false`. No `refusal` answer type.
- Extract shapes: input `[{state?, fields: {<name>: <field spec>}, images?, reference_date?, options?}]`; output `[{answers: {<name>: {type, value, guess, confidence, p_null, span, ...}}, truncated, state_text?}]`. Example span name `extract clairic`.

### sentry-javascript (`origin/develop` 82e7035, 2026-12-05)

Every path below is under `packages/server-utils/src/`.

| Integration | Trigger | Op / name | Since |
|---|---|---|---|
| `typesafeIntegration` (**default**, Node and other server SDKs) | `TypeSafeClient.systemOne()` in `@typesafe-ai/sdk >=0.5.0 <1`, via an orchestrion diagnostics channel (`integrations/typesafe.ts:66-70`); `instrumentTypeSafeClient()` for runtimes without it | `gen_ai.decide`, `decide <model>`, origin `auto.ai.typesafe`, provider `typesafe` (`ai/typesafe/index.ts:46-63`) | 11.1.0 (2026-09-28) as `gen_ai.evaluate`; renamed in 11.7.0 (2026-10-12) |
| `vercelAIIntegration` | AI SDK channel events `experimental_decide` and the older `experimental_evaluate` (`integrations/vercel-ai/vercel-ai-dc-subscriber.ts:591-603`); `experimental_extract` → `gen_ai.extract` (`:604-617`) | `gen_ai.decide` / `gen_ai.extract` | decide 11.5.0 (2026-10-07); extract 11.18.0 (2026-11-25) |
| `openAIIntegration` | `decisions.create` (`ai/openai/constants.ts:16`) | `gen_ai.decide` | 11.8.0 (2026-10-15) |
| `googleGenAIIntegration` | `decisions.create` (`ai/google-genai/constants.ts:17`) | `gen_ai.decide` | 11.14.0 (2026-11-17) |
| `langChainIntegration` | `@langchain/typesafe` `TypeSafeClassifier` and `modelRouterMiddleware` (`ai/langchain/typesafe-classifier.ts`) | `gen_ai.decide`, origin `auto.ai.langchain` | 11.6.0 (2026-10-08) |
| `mastraIntegration` | Mastra span type `classifier_evaluation` (`ai/mastra/constants.ts:45`); Mastra **scorers are dropped** (`:30-31`) | `gen_ai.decide` | 11.6.0 |
| Workers AI (Cloudflare) | model ID prefix `typesafe/jev` or `@cf/cloudflare/clef` → decide; `@cf/cloudflare/clairic` → extract (`ai/workers-ai/utils.ts:51-56`) | `gen_ai.decide` / `gen_ai.extract` | 11.3.0 (2026-10-02) |

- **What `typesafe` is:** `@typesafe-ai/sdk` is "TypeScript SDK for the TypeSafe API" (npm, created 2026-09-12, 0.7.0 on 2026-10-14, repo `typesafe-ai/typesafe-sdk-js`). TypeSafe runs Jev, a decision model; its endpoint is `/v1/systemone`. It is not a type-checking library.
- **What triggers a decide span:** only these decision APIs. `generateObject` with an enum, or `generateText` with `Output.choice`, maps to the normal `invoke_agent`/chat spans (`vercel-ai-dc-subscriber.ts:561-566`), never to decide.
- **Attributes set on decide spans:** `sentry.origin`, `gen_ai.operation.name=decide`, `gen_ai.provider.name`, `gen_ai.request.model` (falls back to the client's `defaultModel`), `gen_ai.response.model`, `gen_ai.usage.input_tokens` / `output_tokens` / `total_tokens`, `gen_ai.input.messages`, `gen_ai.output.messages`, error status on failure, and `gen_ai.agent.name` / `gen_ai.conversation.id` when inside a LangChain agent. **No top-level choice, score or confidence attribute.** Confidence is copied into the answers JSON; for the AI SDK it is lifted from `providerMetadata.typesafe|openai.confidence` (`vercel-ai-dc-subscriber.ts:837-862`).
- **Message shape actually emitted:** `[{type:'evaluation', state, questions}]` and `[{type:'evaluation', answers}]` (`ai/core/utils.ts:196-203`). OpenAI and Google answers are re-keyed into the Jev layout (`ai/openai/mapping.ts:13-16, 62-64`).
- **Router shape (test evidence):** in `dev-packages/node-integration-tests/suites/tracing/langchain/v1/decisions/test.ts:111-126` the decide span for a model router has `gen_ai.agent.name=support_agent` and the **same parent as the chat span** it routes to.
- Reference apps: `dev-packages/e2e-tests/test-applications/node-openai-decisions`, `node-mastra`, `cloudflare-mastra`.

### sentry-python (`origin/master` 20004c6, 2026-12-04)

- `sentry_sdk/integrations/typesafe.py`: wraps `TypeSafeClient.system_one` and `AsyncTypeSafeClient.system_one` (`typesafe-sdk >= 0.7`). It is **opt-in**: not in `_AUTO_ENABLING_INTEGRATIONS`; you add `TypeSafeIntegration()` yourself.
- Span: `sentry.op=gen_ai.decide` (`:244`, `:330`), name `decide <model>`, `gen_ai.provider.name=typesafe`, `gen_ai.operation.name=decide`, request/response model, input/output tokens (no total), input/output messages with `"type": "evaluation"` (`:255`, `:296`). Questions are normalised to `noul`/`choice`/`score`; answers keep `noul`, `choice`, `probabilities`, `confidence`, `legend`.
- **Release split:** 2.71.0 (2026-09-28, integration added) through **2.77.0 (2026-11-25) emit `gen_ai.evaluate`**. 3.0.0 (2026-11-23) and later emit `gen_ai.decide` (rename commit c92ee0161, 2026-10-13, PR #7968).
- Nothing else in sentry-python emits decide: no OpenAI or Google `decisions.create`, no pydantic-ai decision mapping, no OpenAI Agents SDK guardrail spans (grep for `decisions`, `decide`, `guardrail` on origin/master).

### sentry-laravel

- [getsentry/sentry-laravel#1181](https://github.com/getsentry/sentry-laravel/pull/1181) "feat(ai): Jev Integration", merged 2026-10-08, umbrella for the stack #1174, #1175, #1176, #1182, #1199. Released in **4.29.0 (2026-10-08)**; release notes: "Add `gen_ai.evaluate` spans for `laravel/ai` 1.0 classifications. Configure this with the `tracing.gen_ai_evaluate` option."
- Source (`src/Sentry/Laravel/Features/ClassificationIntegration.php`, same at 4.29.0, 4.31.0 (2026-11-19), 5.0.0-beta1 (2026-11-18) and master on 2026-12-05): listens to `Laravel\Ai\Events\Classifying` / `Classified`; `setOp('gen_ai.evaluate')`, `gen_ai.operation.name => 'evaluate'`, description `evaluate <model>`, origin `auto.ai.laravel`; sets request/response model, provider, token usage, input/output messages with `'type' => 'evaluation'` (`Classification/ClassificationMessageFormatter.php`), and attaches the conversation ID (`AiIntegration::attachSpanToConversation`, #1182). Boolean questions are mapped to `noul`.
- **Dates:** Laravel shipped `gen_ai.evaluate` on 2026-10-08. Conventions deprecated it 4 days later (2026-10-12, 0.27.0). No sentry-laravel PR to rename it exists (PR search 2026-12-05).
- Failures: it finishes the span with an error on HTTP 4xx/5xx, connection failure or provider failover. It does **not** listen to `laravel/ai`'s `ClassificationFailed` event (added to laravel/ai 2026-10-14). Unfinished spans are closed as `deadline_exceeded` only when evicted from a bounded map (`ClassificationIntegration.php:38-40`).
- Docs: [Laravel agent tracing, "Trace Jev Evaluations"](https://docs.sentry.io/platforms/php/guides/laravel/agent-tracing/) documents `gen_ai.evaluate` and records content only when `send_default_pii` or `data_collection.gen_ai` allows it.

### Sentry product

- [Conversations docs, "Decision Spans"](https://docs.sentry.io/product/agents/conversations/) (last updated 2026-11-03):
  - A decision is recognised by `gen_ai.operation.name = decide`.
  - In the **Transcript** it is a row like a tool call: evaluator, a one-line result (e.g. `wants_refund: Yes, department: billing, urgency: high (1.96)`), duration. The Timeline shows the same line.
  - Detail **Input**: evaluated text plus one card per question (instructions, type, allowed answers; score scale `0 · low`…).
  - Detail **Output**: one card per answer, a probability bar per option or score level, and a confidence percentage. Pretty/Raw toggle; unrecognised entries are tagged **Unrecognized**.
- Frontend source (`getsentry/sentry` origin/master 1546283, 2026-12-04, `static/app/views/insights/pages/agents/utils/evaluation.ts`):
  - It accepts operation names `decide` **and** `evaluate` (`:273`), so Laravel and Python 2.x spans still render.
  - It requires `type: z.literal('evaluation')` on the input and output item (`:172-180`). Without that key the span is not parsed as a decision.
  - Answer types: `boolean`/`predicate` with `probability`, `noul` with `noul`, `score`, `choice`, and `refusal` (added 2026-10-19, `17472082b75`).
  - Extract spans have their own parser (`utils/extraction.ts:146`).
- Relay (`origin/master` af86373, 2026-12-04) has no special handling for decide, evaluate or `gen_ai.evaluation.*`.

---

## Part 3: recommendation

### Proposed app

A support inbox (or chat) endpoint:
1. **Gate + route** in one decide call: `in_scope` (yes/no), `department` (choice: billing / technical / other), `urgency` (score: low / medium / high).
2. If in scope and confident, `invoke_agent` for the chosen department's agent.
3. **Judge** after the reply: a second decide call with `resolves_issue` (yes/no) and `tone` (choice).

Ship it as a decision-model build. In README text, contrast it with a structured-output build (`Output.choice` / instructor / `Prism::structured`) to explain why that one shows up as a chat span instead.

### Draft trace contract (plain assertions)

Request-level
1. One trace per request, rooted at the HTTP server span.
2. Every `gen_ai.*` span in the request carries the same `gen_ai.conversation.id` (set from the chat or ticket ID).

Gate/route classifier span
3. Exactly one span with `sentry.op = gen_ai.decide` and `gen_ai.operation.name = decide` runs before the agent. Its name is `decide <model>`. Laravel today: `gen_ai.evaluate` / `evaluate` / `evaluate <model>` (see gaps); the test should accept both until that is fixed.
4. Its parent is the request span, and it is a **sibling of** the `gen_ai.invoke_agent` span. It ends before `invoke_agent` starts. When the classifier runs inside the agent (LangChain `modelRouterMiddleware`), it is instead a child of `invoke_agent`, a sibling of the routed `gen_ai.chat`, with `gen_ai.agent.name` set.
5. Required attributes:
   - `gen_ai.provider.name`
   - `gen_ai.request.model`
   - `gen_ai.response.model`
   - `gen_ai.usage.input_tokens` and `gen_ai.usage.output_tokens`, both > 0
   - `sentry.origin` starting `auto.ai.`
6. `gen_ai.input.messages` parses to `[{type:"evaluation", state:<the user message>, questions:{in_scope:{type:"noul"…}, department:{type:"choice", criteria:{…}}, urgency:{type:"score", criteria:[…]}}}]`.
7. `gen_ai.output.messages` parses to `[{type:"evaluation", answers:{…}}]`:
   - every question key has an answer
   - `department.choice` is one of the criteria keys
   - `department.confidence` is in [0,1]
   - `probabilities` sum to about 1
   - `in_scope.noul` is in [0,1]
8. Latency: the decide span duration is > 0. Do not assert an absolute bound against a real provider. With a mock provider, assert it is shorter than the agent span.
9. The app records the routing result where it can be searched, because no conventions attribute exists for it. Set `app.classifier.label` and `app.classifier.confidence` on the request span, and assert them. This is a workaround; see the conventions gaps.

Agent span
10. `gen_ai.invoke_agent` with `gen_ai.agent.name` equal to the routed department's agent. Its model calls are children.

Judge span
11. A second `gen_ai.decide` after `invoke_agent` ends: same parent, same conversation ID, questions `resolves_issue` and `tone`, `state` = the agent's reply.

Unhappy paths
12. **Low confidence** (`department.confidence` below the app's threshold, e.g. 0.6): the decide span status is `ok`, because a low score is not an error. The app does not invoke a department agent. It either hands off to a human, with `app.classifier.outcome = escalated`, or re-runs on a stronger model, which shows as a second decide span. There is no error event.
13. **Refused or out of scope** (`in_scope.noul` < 0.5, or a `refusal` answer from OpenAI Decisions): decide span status `ok`, no `invoke_agent` span, the app returns a canned reply, `app.classifier.outcome = blocked`. The transcript still shows the decision row.
14. **Provider error** (4xx/5xx/timeout): the decide span has error status (`internal_error` or an HTTP-derived status), an error event is linked to the trace, and no agent span follows.
15. With `recordInputs`/`recordOutputs` (or `data_collection.gen_ai`) off, the same spans exist without `gen_ai.input.messages` / `gen_ai.output.messages`.

### Languages

| Pick | Stack | Why | Caveat |
|---|---|---|---|
| 1 | **JS/TS**: AI SDK `experimental_decide` (or `openai.decisions.create`) in Next.js or Node | Default integrations, all emit `gen_ai.decide`; widest provider choice (TypeSafe, OpenAI, Google, Gateway). Fits the repo's existing Next/Node rows. | `experimental_` API; needs `ai >= 7.0.128` and `@sentry/node >= 11.5`. |
| 2 | **Laravel**: `laravel/ai` `Classification::of()->questions()->classify()` | The most idiomatic classifier API of any framework; automatic spans; conversation ID supported. | Emits deprecated `gen_ai.evaluate` today. |
| 3 | **Python**: `typesafe-sdk` + `TypeSafeIntegration()` (or pydantic-ai with a decision model) | Python is where most real classifiers live. | Opt-in integration; `decide` only on SDK 3.x; pydantic-ai, instructor and OpenAI Decisions calls produce no decide span. |

Skip Go and Rust: no decision-model wrappers, and no Sentry decide instrumentation.

### Gaps

| Class | Gap | Evidence |
|---|---|---|
| conventions | The decide message shape disagrees. Conventions examples and the schemas merged 2026-11-26 ([#833](https://github.com/getsentry/sentry-conventions/pull/833), [#834](https://github.com/getsentry/sentry-conventions/pull/834)) have no `type` key and set `additionalProperties: false`. JS, Python and Laravel all emit `type:"evaluation"`, and the product **requires** it. A schema-valid span would not render as a decision. | conventions `gen_ai__input__messages.json:17`; JS `ai/core/utils.ts:196-203`; Python `typesafe.py:255`; sentry `evaluation.ts:172-180` |
| conventions | No searchable attribute for the label, choice, score or confidence, so you cannot group, alert or build a dashboard on "department = billing" or "confidence < 0.6". Answers exist only inside a JSON string. | grep of `model/attributes` |
| conventions | Answer types: the schema has only `noul`/`choice`/`score`. OpenAI Decisions uses `predicate`, and returns `refusal`. The product and docs accept `predicate`, `boolean` and `refusal`, and the manual-instrumentation docs use `type:"boolean"`. | OpenAI API ref; sentry `evaluation.ts:37-73` |
| conventions | Naming split: `gen_ai.evaluate` deprecated 2026-10-12, but still emitted by Laravel and Python 2.x. Also no OTel counterpart: OTel's `gen_ai.evaluation.result` event is not in sentry-conventions and Relay does not map it. | `model/op/gen_ai.json:62-66`; Relay grep |
| conventions | No op or attribute for guardrails or moderation, e.g. a tripwire triggered or a blocked flag. OTel's proposal is open in [semantic-conventions-genai#427](https://github.com/open-telemetry/semantic-conventions-genai/pull/427). | `model/op/gen_ai.json` |
| conventions | Naming split with OTel: Sentry's operation name is `decide`; the open OTel PR [#596](https://github.com/open-telemetry/semantic-conventions-genai/pull/596) proposes `decision` plus a `gen_ai.decision.results` attribute; OpenInference uses span kind `DECISION`. Worth aligning before OTel merges. | PR #596, checked 2026-12-05 |
| sdk (laravel) | Emits `gen_ai.evaluate` in 4.29.0–4.31.0, 5.0.0-beta1 and master; the config key is `tracing.gen_ai_evaluate`. Does not handle `ClassificationFailed`. | `ClassificationIntegration.php:74,85,88` |
| sdk (python) | The 2.x line (2.77.0, 2026-11-25) emits `gen_ai.evaluate`. The integration is opt-in. No decide spans for OpenAI or Google `decisions.create`, pydantic-ai decision models, or Agents SDK guardrails. | tags 2.77.0 / 3.0.0 |
| sdk (js) | Mastra scorers (LLM-as-judge) are dropped, not traced. A stale comment at `ai/typesafe/index.ts:48` says the rename to decide "comes in a follow-up" next to code that already uses it. | `ai/mastra/constants.ts:30-31` |
| framework | Structured-output classifiers (AI SDK `Output.choice`, instructor, DSPy, Prism structured, rig extractors) have no "this is a classification" signal, so Sentry shows them as chat. Only decision-model APIs get the decision UI. | `vercel-ai-dc-subscriber.ts:561-566` |
| product | Decision answers are only visible in the transcript and span detail. Without attributes (above) there is no list column or aggregate such as a confidence histogram or label distribution. The docs' answer-type list omits `noul` even though the UI renders it. | Conversations docs 2026-11-03; `evaluation.ts:41-43` |
