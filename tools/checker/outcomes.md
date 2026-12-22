# What can I actually see in Sentry?

A run can pass while a customer’s transcript is wrong. Start with what you saw.

| What you’re trying to do | What happened on December 16, 2026 | Where to look |
| --- | --- | --- |
| Follow a Slack conversation | The transcript showed a request for calorie estimates that the person never typed. | [Who wrote it?](#eve-who-asked-the-question) |
| Read the event planner’s answer | Mastra returned the answer. The replay showed a blank reply. | [How was the answer recorded?](#mastra-where-did-the-answer-go) |
| Find the logs for a conversation | Searching by conversation ID missed all 20 Eve logs. Searching by trace found them. | [How do I find the logs?](#logs-how-do-i-find-them) |

These are synthetic conversations. We queried hosted Sentry and replayed the responses locally in [Sentry’s Messages panel](https://github.com/getsentry/sentry/blob/bcbcfb2eb42a14f84df401833c5f7c95cf659e7d/static/app/views/explore/conversations/components/messagesPanel.tsx#L94-L111). That tests the display code at the linked revision. The deployed page may differ. The links below require project access and expire with retention.

## Eve. Who asked the question?

The [original workshop bot](https://github.com/getsentry/sentry-agent-tracing-examples/tree/496d6e65fd3e199093eb264d0c5102fcfd519d2f/examples/channel-bot/js-eve) took lunch orders in Slack. Someone asked for ramen and picked Ramen Koda. The bot then asked a second model to estimate the calories in each dish.

When we replayed the conversation locally, the transcript showed **“Estimate the nutrition of each restaurant menu item below…”** as a third message from the person in Slack. The [bot’s code](https://github.com/getsentry/sentry-agent-tracing-examples/blob/496d6e65fd3e199093eb264d0c5102fcfd519d2f/examples/channel-bot/js-eve/agent/tools/estimate_nutrition.ts#L49-L67) wrote that prompt.

The [simpler example](../../examples/channel-bot/js-eve/) now answers a follow-up about one dish. It keeps the second model call. The trace links here show the original order.

**To check who sent it**, open the [trace for the restaurant choice](https://sentry-developer-experience.sentry.io/explore/traces/trace/5eb098f561ab4907afb0f377b15795a4/). Find the tool called `estimate_nutrition`. The model call inside it is labeled `nutrition-estimator`. Its input is the extra line in the transcript.

<details>
<summary>Why the bot’s prompt appeared in the main conversation</summary>

The second model receives the bot’s prompt with the role `user`. To tell who that user is, [Sentry follows the links between spans](https://github.com/getsentry/sentry/blob/bcbcfb2eb42a14f84df401833c5f7c95cf659e7d/static/app/views/explore/conversations/utils/conversationMessages.ts#L648-L670). In this trace the tool sits alongside the bot. Sentry can trace the prompt back to the tool, but the link from the tool to the bot is missing.

The [ramen order](https://sentry-developer-experience.sentry.io/explore/agents/conversations/wrun_01MA0B2SHFET9FJA595HBMVGNM/?project=4512607044304896&statsPeriod=14d) and [restaurant choice](https://sentry-developer-experience.sentry.io/explore/agents/conversations/wrun_01MA0BJEZMYZNRA3VXX5AT8FCD/?project=4512607044304896&statsPeriod=14d) each showed three customer messages instead of two in the local replay. A separate one-question conversation without an estimate showed one.

In [a local experiment](../../docs/system/drafts/eve-tools-outside-agent-span.md), we gave the bot one agent span from each Slack request through the final reply. Both transcripts then showed two customer messages. We could still read the bot’s prompt inside the tool call. We haven’t tested this change in a running bot.

The bot only records message text in public channels. In the direct message test, the trace contained timing and token counts but no message text.

</details>

## Mastra. Where did the answer go?

Our Mastra example uses an AI agent to plan parties. Asked to find a venue for 40 guests, the [agent](https://sentry-developer-experience.sentry.io/explore/agents/conversations/event-1a0a89c2/?project=4512584132526083&statsPeriod=14d) answered “Harbour Hall fits 40 guests for $900 a night…” but the local replay showed a blank final message. We saw the same result when replaying a [failed cancellation](https://sentry-developer-experience.sentry.io/explore/agents/conversations/event-c2826541/?project=4512584132526083&statsPeriod=14d).

**Open the [planner trace](https://sentry-developer-experience.sentry.io/explore/traces/trace/49f147569eb14753b54e7f249dffeeb8/)** and inspect the event planner’s output. Both answers reached Sentry.

<details>
<summary>Why the SDK change helps and what still needs testing</summary>

The SDK sent an object with a `text` property. The [transcript reader](https://github.com/getsentry/sentry/blob/bcbcfb2eb42a14f84df401833c5f7c95cf659e7d/static/app/views/explore/conversations/utils/conversationMessages.ts#L1210-L1245) expects a list of messages. For example, the same answer can be represented two ways.

```json
{"text":"Harbour Hall"}
```

```json
[{"role":"assistant","parts":[{"type":"text","content":"Harbour Hall"}]}]
```

Applying the [proposed SDK conversion](https://github.com/getsentry/sentry-javascript/pull/27454) to copies of both hosted responses restored the exact answers. Neither stored example had reasoning or warnings.

For a separate test, we ran Mastra 1.89.0 with a scripted provider. We replayed the agent and model messages in a copy of the same two-span structure. The answer was “Harbour Hall” in every case.

| Model output | [Open SDK proposal](https://github.com/getsentry/sentry-javascript/pull/27454) | Local revision |
| --- | --- | --- |
| Plain text | Answer visible | Answer visible |
| With reasoning | Answer missing | Answer visible |
| With a provider warning | Answer missing | Answer visible |
| With both | Answer missing | Answer visible |

The local revision uses Mastra’s combined reasoning text and keeps provider warnings out of the message. It hasn’t shipped.

</details>

## Logs. How do I find them?

**Search the spans by conversation ID first.** Open each matching trace and select its logs. One conversation can cover several traces. For the [restaurant choice](https://sentry-developer-experience.sentry.io/explore/agents/conversations/wrun_01MA0BJEZMYZNRA3VXX5AT8FCD/?project=4512607044304896&statsPeriod=14d), the traces for the [first turn](https://sentry-developer-experience.sentry.io/explore/traces/trace/37789df6cc004806b0c59782a731368c/) and [second turn](https://sentry-developer-experience.sentry.io/explore/traces/trace/5eb098f561ab4907afb0f377b15795a4/) each returned three logs.

<details>
<summary>Repeat the search and see why the ID can be present but unsearchable</summary>

In the Eve project, select a time range that includes December 16, 2026. Run these searches separately in Logs.

| Search | Matching logs |
| --- | ---: |
| `trace:37789df6cc004806b0c59782a731368c` | 3 |
| `trace:37789df6cc004806b0c59782a731368c has:gen_ai.conversation.id` | 0 |
| `gen_ai.conversation.id:"wrun_01MA0BJEZMYZNRA3VXX5AT8FCD"` | 0 |

Across seven traces, all 20 log details contained the expected ID. All 20 matched a user ID filter within their traces. Each trace also returned matching spans when filtered by conversation ID. Adding the same conversation ID to the logs again would duplicate data the app already supplied.

The [backend investigation](../../docs/system/drafts/log-search-conversation-id.md) points to a possible mismatch. Log details can read the original attribute while search reads a separate column. The hosted searches confirm the symptom. The exact server revisions and cause remain unverified.

</details>

## How to read other results

1. **What did the app do?** The [scenario driver](evidence.md) records the actual answer, action or decision.
2. **What left the app?** The SDK column includes the app’s own instrumentation. Check the [manual steps](../../docs/system/ledger-table.md) before assuming the SDK does everything automatically.
3. **Can I find it in Sentry?** The hosted column checks stored data and specific searches. Emulated runs skip this column. A skipped or inconclusive result leaves the question open.
4. **Does it display correctly?** [Replay the conversation](README.md#check-a-conversation) or inspect the deployed page. A successful API lookup alone cannot answer this.

<details>
<summary>Why a missing SDK field can still give the right result</summary>

For example, [Mastra](../../examples/multi-agent/js-mastra/README.md) omitted the caller on tool spans. A hosted search still returned all six tools with the right caller. We [closed the SDK proposal](https://github.com/getsentry/sentry-javascript/pull/27452) because the hosted filter worked. [Sentry’s span processor](https://github.com/getsentry/sentry/blob/6a4b7c8a7e1431b5f5bdd1e4df7db949ce676bd7/src/sentry/spans/consumers/process_segments/enrichment.py#L147-L192) can fill the caller from an ancestor. Use this code to explain a difference and the live check to catch changes.

</details>

## Before asking a maintainer to act

1. Reproduce with pinned versions and synthetic inputs. Follow the documented setup and remove app workarounds in a disposable copy. Record the smallest failing case and a working control.
2. State the effect someone can observe. Query the exact trace and spans before claiming missing hosted data. For a display problem, also reproduce it using the product’s own reader or page. For startup crashes and data leaving an app, local evidence can establish the impact. Record extra setup separately.
3. Check the contract, existing reports and intentional behavior. Correct setup locally. Use a single discussion for an unresolved policy, such as [explicit user IDs across Python signals](https://github.com/getsentry/sentry-python/discussions/8526). Draft a bug only when the evidence shows a defect. Filing still needs owner approval.
4. Run `pnpm --dir tools/checker ledger watch` to see the [weekly read-only report](../../.github/workflows/upstream-watch.yml). It follows ledger links and [fixes outside the ledger](ledger/upstream.yaml). It compares the fixing commit with the highest stable version among the latest 50 GitHub releases. Backports and cherry-picks may need manual confirmation.
5. The [weekly release check](ledger/retests.md) retests eligible fixes in disposable copies. Review any manual cases, verify hosted claims live and check the deployed page for display problems. Retire a workaround only after the affected scenarios pass without it.

## What Sentry's JavaScript SDK 11.29.0 fixed

On December 21, 2026 we ran the JavaScript examples with real models and searched hosted Sentry for the spans. The December 15 results below describe the older SDK.

| What you're trying to do | On December 15 | With 11.29.0 |
| --- | --- | --- |
| Find every AI call of one feature by its function ID in [chat](../../examples/chat/js-ai-sdk/), [Eve](../../examples/channel-bot/js-eve/), [MCP](../../examples/mcp/js-mcp-sdk/), [retrieval](../../examples/rag/js-ai-sdk-rag/) and the [classifier](../../examples/classifier/js-ai-sdk-decide/) | Only the agent spans matched | All 77 model and tool spans matched too. Embeddings and decisions still have no ID. |
| See which [Flue](../../examples/background/js-flue/) reviewer did the work | All nine agent spans showed the lead's name | The lead and both reviewers each have three agent spans. Their 18 model calls and 12 tools show the right caller. |
| Group failed tools by cause | `error.type` was missing | Thrown errors carry their class and returned MCP errors carry `tool_error`. Flue still leaves it out. |

## Earlier results

<details>
<summary>Go and Rust examples and the December 15 review of the first 19 examples</summary>

## Go and Rust additions

Five examples add eight exceptions to the 33 in the earlier review. Use the [ledger](../../docs/system/ledger-table.md) for current counts.

| Examples | Exceptions in the outgoing spans | What the live check found |
| --- | --- | --- |
| [Go chat](../../examples/chat/go-anthropic/) | Two missing names, on the runner and on its children | Neither name is searchable. The conversation still has the question and answer for each turn. |
| [Go ADK](../../examples/background/go-adk/) and [Rust Rig](../../examples/background/rust-rig/) | One child attribution exception per example | Hosted Sentry resolves the caller from the agent. Both jobs require that result to keep passing. |
| [Go MCP](../../examples/mcp/go-mcp-sdk/) and [Rust MCP](../../examples/mcp/rust-rmcp/) | Two exceptions per example from the same JavaScript client | The agent is searchable by function ID. Its children still lack a caller. Server spans join the client trace through the handlers in each example. |

## Review of the first 19 examples on 15 December 2026

The checker allowed 33 known differences in what the first 19 apps sent. The same missing field in three apps counts three times. An app can also label an AI operation with a function ID, a name the developer chooses so they can find that operation in Sentry. The [earlier sample](https://github.com/getsentry/sentry-agent-tracing-examples/tree/25d27fd8a066fd1cb08c3ed5b531a6e2bd71aeb5/examples) supplied the baseline. The three JavaScript examples below now provide explicit function IDs.

### What users can find

- **Deployed Conversations page.** A manual check of one synthetic failed-tool conversation per content-enabled example found the question in all 11 transcripts and the final answer in 10. [JavaScript chat](https://sentry-developer-experience.sentry.io/explore/agents/conversations/chat-tool-fail-mxp886ra/?project=4511871724290048&statsPeriod=14d) showed both. The [Mastra planner](https://sentry-developer-experience.sentry.io/explore/agents/conversations/event-c73dcee3/?project=4512584132526083&statsPeriod=14d) showed the question and the handoff but omitted the final answer that the API returned. These links require project access and expire with retention.
- **Errors and logs.** Across 14 pending checks in the [hosted run](https://github.com/getsentry/sentry-agent-tracing-examples/actions/runs/49657576915) and [Board run](https://github.com/getsentry/sentry-agent-tracing-examples/actions/runs/49657581375), searching the turn traces found seven errors and 14 logs. Filtering by conversation ID found none of those records. The old summaries lacked timestamps for another 26 logs, so their relationship to the turns remains unknown. The new checks compare individual records.
- **Controls.** Both errors explicitly tagged by JavaScript chat and Eve were searchable. Six Eve logs displayed the ID in their details but a search for it returned none. A missing filter result alone cannot tell us whether a field was sent. See the [backlog review](backlog.md) for the remaining questions.

### Twelve omissions where the hosted query worked

A live run fails if one of these [verified results](src/evaluator/outcomes.ts) disappears, even if the raw omission remains expected.

| Pairs | Example and outgoing data | What hosted Sentry returned | App work and next step |
| --- | --- | --- | --- |
| 2 | [Chat](../../examples/chat/js-ai-sdk/) and [Eve](../../examples/channel-bot/js-eve/) omit the agent name | The declared function ID identified 6/6 and 30/30 agent spans respectively | Keep the explicit function IDs. This proves only root identification. |
| 3 | [Classifier](../../examples/classifier/js-ai-sdk-decide/), [MCP](../../examples/mcp/js-mcp-sdk/) and [retrieval](../../examples/rag/js-ai-sdk-rag/) omit the agent name | Supplying a function ID identified all six agent calls across seven live scenarios. The out-of-scope classifier ran no agent. | Keep the ID in each app. |
| 2 | [Mastra](../../examples/multi-agent/js-mastra/) tools and [LangChain](../../examples/rag/python-langchain/) embeddings omit the caller | Six tools and six embeddings carried the caller, including the embeddings' cost under the agent filter | No extra naming hook. The Mastra proposal is closed. Drop the LangChain report. |
| 4 | [Pydantic AI](../../examples/chat/python-pydantic-ai/), [TypeSafe](../../examples/classifier/python-typesafe/), [OpenAI Agents](../../examples/multi-agent/python-openai-agents/) and [FastMCP](../../examples/mcp/python-fastmcp/) lack the current input field | User messages were present on 8/8, 2/2, 8/8 and 5/5 sampled chat spans respectively | Keep the [field migration](https://github.com/getsentry/sentry-python/issues/8426) visible. The recurring check tests the first call per conversation where content is enabled. |
| 1 | [Mastra](../../examples/multi-agent/js-mastra/) wraps the list of input messages in an object | Both first calls retained the user role. The Conversations API returned the exact prompt and reply in both scenarios. | The [frontend replay](README.md#check-a-conversation) recovered both prompts and neither final reply. Replaying the [proposed SDK conversion](https://github.com/getsentry/sentry-javascript/pull/27454) recovered both replies. |

### Other observations

These are reported separately. Existing required checks, including ingestion, costs, privacy and errors, still fail on regressions. A new hosted observation alone does not fail a run until we have verified the expected result.

| Pairs | Example and outgoing data | Effect | App work and next step |
| --- | --- | --- | --- |
| 2 | JavaScript chat and Eve omit names on child calls | The identifying function ID stopped at the agent. None of the 18 chat or 50 Eve child spans carried it. | Retest [function ID propagation](https://github.com/getsentry/sentry-javascript/pull/27455) with the explicit IDs. An ID is distinct from an agent name. |
| 3 | [JavaScript classifier](../../examples/classifier/js-ai-sdk-decide/), [MCP](../../examples/mcp/js-mcp-sdk/) and [retrieval](../../examples/rag/js-ai-sdk-rag/) omit child names | None of 26 model and tool spans carried the supplied ID | Keep this separate from identifying agents. Retest [ID propagation](https://github.com/getsentry/sentry-javascript/pull/27455). |
| 3 | [Flue](../../examples/background/js-flue/) names reviewers after the lead, omits distinct child names and uses multiple conversation IDs per review | All nine agent spans showed the lead's name. Each trace had three conversations. | Retest the [delegate name fix](https://github.com/getsentry/sentry-javascript/pull/27453). Flue gives tasks distinct IDs by design. Grouping them is a product question. |
| 1 | Eve executes tools outside an agent span | The tool's trace is available but its parent chain cannot identify the agent | Keep [turn ownership](../../docs/system/drafts/eve-tools-outside-agent-span.md) as a framework question. |
| 7 | JavaScript chat, Eve, Flue, JavaScript retrieval, LangChain, Pydantic AI and OpenAI Agents omit the failure type | All seven sampled failed tools had error status without `error.type`. Both retrieval failures linked to error events. | Keep checking status. Ask [one shared question](https://github.com/getsentry/sentry-javascript/discussions/27457) about grouping failures by type. |
| 1 | The coding factory also allows a missing failure type | The factory was added separately and was outside this hosted sample | Verify independently. Do not count it as another confirmed incident. |
| 2 | [Laravel chat](../../examples/chat/laravel-ai/) can lose a failed tool span or the prompt on a failed model call | Hosted Sentry kept the exception without the failed tool span. The provider error is emulated only. | Keep the content setting and both exceptions until the [tool](https://github.com/getsentry/sentry-laravel/pull/1287) and [model](https://github.com/getsentry/sentry-laravel/pull/1316) fixes pass their failure scenarios. |
| 1 | [Laravel classification](../../examples/classifier/laravel-ai-classify/) sends `evaluate` | Three classifications appeared under the old operation. A `decide` filter found none. | The [rename](https://github.com/getsentry/sentry-laravel/pull/1317) affects saved filters and alerts. Plan the migration before dropping the exception. |
| 1 | Mastra nests model spans | A live rerun returned 5 model spans for 10 requests. | Check per-step coverage separately from the transcript. |

</details>
