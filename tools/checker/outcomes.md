# What an expected failure means

An expected failure records a specific omission in the example's outgoing data. A hosted query can still work. An example that passes may also depend on a workaround. Read the three columns together.

- **SDK with app code** shows what the app actually sent. Sentry Local captures envelopes in emulated runs. Examples with `transport: otlp` use the checker’s HTTP receiver for OpenTelemetry and envelopes. The live receiver keeps a copy while forwarding to hosted Sentry. The [contracts](../../docs/system/contracts.md) and privacy checks still apply.
- **Hosted Sentry** shows what came back for those trace and span IDs. A pass covers only the stated query. It says nothing about how a Sentry page renders the data. The search check reads the user role in a list or a wrapped list. For content-enabled turns the [live check](src/conversation.ts) also compares prompts and replies with the Conversations API. The optional [frontend replay](README.md#check-a-conversation) runs a local copy of the reader. Open the transcript link to verify the deployed page. A missing span fails live readback. An emulated run cannot establish hosted behavior.
- **Application code** lists related [ledger entries](../../docs/system/ledger.md). An app choice supplies information such as a conversation ID. A workaround compensates for missing behavior. A passing check with a workaround says nothing about an unmodified SDK.

For example, [Mastra](../../examples/multi-agent/js-mastra/README.md) omitted the caller on tool spans. A hosted search still returned all six tools with the right caller. We [closed the SDK proposal](https://github.com/getsentry/sentry-javascript/pull/27452) because the hosted filter worked. [Sentry’s span processor](https://github.com/getsentry/sentry/blob/6a4b7c8a7e1431b5f5bdd1e4df7db949ce676bd7/src/sentry/spans/consumers/process_segments/enrichment.py#L147-L192) can fill the caller from an ancestor. Use this code to explain a difference and the live check to catch changes.

The [app evidence guide](evidence.md) describes the checks added since this review. In particular, [Flue](../../examples/background/js-flue/example.yaml) now requires each reviewer to appear under its own name. This makes a previously documented omission an explicit expected failure.

## Go and Rust additions

Five examples add eight exceptions to the 33 in the earlier review. Use the [ledger](../../docs/system/ledger-table.md) for current counts.

| Examples | Exceptions in the outgoing spans | What the live check found |
| --- | --- | --- |
| [Go chat](../../examples/chat/go-anthropic/) | Two missing names, on the runner and on its children | Neither name is searchable. The conversation still has the question and answer for each turn. |
| [Go ADK](../../examples/background/go-adk/) and [Rust Rig](../../examples/background/rust-rig/) | One child attribution exception per example | Hosted Sentry resolves the caller from the agent. Both jobs require that result to keep passing. |
| [Go MCP](../../examples/mcp/go-mcp-sdk/) and [Rust MCP](../../examples/mcp/rust-rmcp/) | Two exceptions per example from the same JavaScript client | The agent is searchable by function ID. Its children still lack a caller. Server spans join the client trace through the handlers in each example. |

## Review of the first 19 examples on 15 December 2026

The 19 examples allow 33 specific exceptions in SDK output, including the coding factory and the Flue reviewer check. Each row counts pairs of one example and one check. Several pairs can share one cause. The [earlier sample](https://github.com/getsentry/sentry-agent-tracing-examples/tree/25d27fd8a066fd1cb08c3ed5b531a6e2bd71aeb5/examples) supplied the baseline. The three JavaScript examples below now provide explicit function IDs.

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

## Before asking a maintainer to act

1. Reproduce with pinned versions and synthetic inputs. Follow the documented setup and remove app workarounds in a disposable copy. Record the smallest failing case and a working control.
2. State the effect someone can observe. Query the exact trace and spans before claiming missing hosted data. For a display problem, also reproduce it using the product’s own reader or page. For startup crashes and data leaving an app, local evidence can establish the impact. Record extra setup separately.
3. Check the contract, existing reports and intentional behavior. Correct setup locally. Use a single discussion for an unresolved policy, such as [explicit user IDs across Python signals](https://github.com/getsentry/sentry-python/discussions/8526). Draft a bug only when the evidence shows a defect. Filing still needs owner approval.
4. Run `pnpm --dir tools/checker ledger watch` to see the [weekly read-only report](../../.github/workflows/upstream-watch.yml). It follows ledger links and [fixes outside the ledger](ledger/upstream.yaml). It compares the fixing commit with the highest stable version among the latest 50 GitHub releases. Backports and cherry-picks may need manual confirmation.
5. The [weekly release check](ledger/retests.md) retests eligible fixes in disposable copies. Review any manual cases, verify hosted claims live and check the deployed page for display problems. Retire a workaround only after the affected scenarios pass without it.
