# What an expected failure means

An expected failure records a specific omission in the example's outgoing data. A hosted query can still work. An example that passes may also depend on a workaround. Read the three columns together.

- **SDK with app code** shows what the app actually sent. Sentry Local captures emulated runs. The live receiver keeps a copy while forwarding to hosted Sentry. The [contracts](../../docs/system/contracts.md) and privacy checks still apply.
- **Hosted Sentry** shows what came back for those trace and span IDs. A pass covers only the stated query. It says nothing about how a Sentry page renders the data. The search check reads the user role in a list or a wrapped list. The [Mastra live check](src/conversation.ts) also compares both sides of the turn with the Conversations API. Only the optional [frontend replay](README.md#check-a-conversation) tests how Sentry interprets that response. A missing span fails live readback. An emulated run cannot establish hosted behavior.
- **Application code** lists related [ledger entries](../../docs/system/ledger.md). An app choice supplies information such as a conversation ID. A workaround compensates for missing behavior. A passing check with a workaround says nothing about an unmodified SDK.

For example, [Mastra](../../examples/multi-agent/js-mastra/README.md) omitted the caller on tool spans. A hosted search still returned all six tools with the right caller. We [closed the SDK proposal](https://github.com/getsentry/sentry-javascript/pull/27452) because the hosted filter worked. [Sentry’s span processor](https://github.com/getsentry/sentry/blob/6a4b7c8a7e1431b5f5bdd1e4df7db949ce676bd7/src/sentry/spans/consumers/process_segments/enrichment.py#L147-L192) can fill the caller from an ancestor. Use this code to explain a difference and the live check to catch changes.

The [app evidence guide](evidence.md) describes the checks added since this review. In particular, [Flue](../../examples/background/js-flue/example.yaml) now requires each reviewer to appear under its own name. This makes a previously documented omission an explicit expected failure.

## Review of the examples on 15 December 2026

The [18 examples in the original review](https://github.com/getsentry/sentry-agent-tracing-examples/tree/25d27fd8a066fd1cb08c3ed5b531a6e2bd71aeb5/examples) declared 31 expected failures. The [coding factory](../../examples/coding-factory/js-pi-durable/example.yaml) adds one more. Each count below is a pair of one example and one check. Several pairs can share one cause. The review used the trace links in each example’s README at that revision. Check the manifests for the current inventory.

### Nine omissions where the hosted query worked

A live run fails if one of these [verified results](src/evaluator/outcomes.ts) disappears, even if the raw omission remains expected.

| Pairs | Example and outgoing data | What hosted Sentry returned | App work and next step |
| --- | --- | --- | --- |
| 2 | [Chat](../../examples/chat/js-ai-sdk/) and [Eve](../../examples/channel-bot/js-eve/) omit the agent name | The declared function ID identified 6/6 and 30/30 agent spans respectively | Keep the explicit function IDs. This proves only root identification. |
| 2 | [Mastra](../../examples/multi-agent/js-mastra/) tools and [LangChain](../../examples/rag/python-langchain/) embeddings omit the caller | Six tools and six embeddings carried the caller, including the embeddings' cost under the agent filter | No extra naming hook. The Mastra proposal is closed. Drop the LangChain report. |
| 4 | [Pydantic AI](../../examples/chat/python-pydantic-ai/), [TypeSafe](../../examples/classifier/python-typesafe/), [OpenAI Agents](../../examples/multi-agent/python-openai-agents/) and [FastMCP](../../examples/mcp/python-fastmcp/) lack the current input field | User messages were present on 8/8, 2/2, 8/8 and 5/5 sampled chat spans respectively | Keep the [field migration](https://github.com/getsentry/sentry-python/issues/8426) visible. The recurring check tests the first call per conversation where content is enabled. |
| 1 | [Mastra](../../examples/multi-agent/js-mastra/) wraps the list of input messages in an object | Both first calls retained the user role. The Conversations API returned the exact prompt and reply in both scenarios. | The [frontend replay](README.md#check-a-conversation) recovered both prompts and neither final reply. Replaying the [proposed SDK conversion](https://github.com/getsentry/sentry-javascript/pull/27454) recovered both replies. |

### Other observations

These are reported separately. Existing required checks, including ingestion, costs, privacy and errors, still fail on regressions. A new hosted observation alone does not fail a run until we have verified the expected result.

| Pairs | Example and outgoing data | Effect | App work and next step |
| --- | --- | --- | --- |
| 2 | JavaScript chat and Eve omit names on child calls | The identifying function ID stopped at the agent. None of the 18 chat or 50 Eve child spans carried it. | Retest [function ID propagation](https://github.com/getsentry/sentry-javascript/pull/27455) with the explicit IDs. An ID is distinct from an agent name. |
| 6 | [JavaScript classifier](../../examples/classifier/js-ai-sdk-decide/), [MCP](../../examples/mcp/js-mcp-sdk/) and [retrieval](../../examples/rag/js-ai-sdk-rag/) lack names on both agents and children | Neither field identified these callers in hosted searches | These examples supply no function ID. Try setting one before attributing missing identifiers to an SDK. |
| 2 | [Flue](../../examples/background/js-flue/) omits child names and uses multiple conversation IDs per review | All nine agent spans showed the lead's name. Each trace had three conversations. | Retest the [delegate name fix](https://github.com/getsentry/sentry-javascript/pull/27453). Flue gives tasks distinct IDs by design. Grouping them is a product question. |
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
5. Once a release contains a fix, install that version in a disposable copy, remove the relevant workaround or expected failure and rerun every affected scenario, including privacy. Recheck hosted claims live. Retire the entry only after verification. A weekly dependency notice only reports a possible recovery when all applicable emulated scenarios pass.
