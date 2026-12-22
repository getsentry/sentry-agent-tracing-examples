# How the checker knows what happened

Start at the app. If a customer asks about a hoodie, follows up about its price, then starts another chat, the app knows which answers it returned and which messages belong together. Sentry can send three perfectly valid traces and still attach the price to the wrong conversation.

The [chat driver](../../examples/chat/js-ai-sdk/scripts/scenario.mts) records the three requests and answers in order. The [scenario](../../examples/chat/js-ai-sdk/example.yaml) declares `conversations: [a, a, b]`. Letters stand for distinct conversations. The checker matches each turn to its own trace, checks the actual IDs and compares both messages. Swapping two answers fails, even if both answers are present somewhere.

## What the results mean

The [shared contract](contracts/shared.yaml) lists the checks, when they apply and which results must also pass after ingestion. [Row contracts](contracts/rows/) add the requirements for each use case. Each example declares its actions. The [checker’s records](ledger/apps/) list exceptions separately. The [generated reference](../../docs/system/contracts.md#application-evidence) brings those rules together.

| Question | Evidence | What must match |
| --- | --- | --- |
| Did the action happen? | Scenario exit status, proxy calls and [app records](src/evidence.ts) | Successful driver, observed model request and one valid record per declared turn. An empty capture alone cannot prove an opt-out. |
| Who said what? | [Turn matching](src/conversation.ts) | Ordered conversation IDs, user prompt and final answer. A tool response or a nested delegate cannot stand in for the agent's answer. |
| Where was a request routed? | [Classifier response](../../examples/classifier/python-typesafe/scenario.py) and the first decision of the turn | Each classifier declares its choice field and an optional probability threshold. In these three apps, a support score below 0.5 means no department. A later judge cannot supply the route. [Decision checks](src/evaluator/row-checks.ts) also validate options, confidence and ordering. |
| Who did the work? | [Job records](src/evaluator/observations.ts), agent names and parent links | Each job has the expected participants. A continued worker trace can include several processes. For calls with an owning agent, hosted attribution compares the caller on the child with its parent. |
| Can I find a failed tool? | The driver's failure case, [tool checks](src/evaluator/shared-checks.ts) and [hosted span search](src/evaluator/outcomes.ts) | Check the tool's name, parent, status, failure type and associated error where required. A missing error type and a successful status are different failures. MCP also checks trace propagation across HTTP. |
| Did retrieval precede the answer? | The embedding request, lookup and answer spans in the [retrieval contract](contracts/rows/rag.yaml) | The lookup must finish before the final model call in that turn. Hosted search also checks the embedding and lookup operations. Ordering uses the SDK timestamps. |
| What did the model consume? | [Provider responses](src/proxy/live-passthrough.ts) and model spans | Count calls separately from tokens. When the provider supplies usage, compare aggregate input and output tokens to the SDK and hosted totals. A framework can combine two calls and still get the total right. |
| What did it cost? | Proxy charge or estimate, and Sentry's price for each stored model call | The proxy enforces the run budget. Hosted checks require positive cost on successful calls. Prices can differ. This does not reconcile a provider bill. |
| What stayed private? | [Privacy checks](src/evaluator/privacy-checks.ts) on the entire outgoing capture, plus a separate hosted scrubbing probe | Depending on policy, keep operational metadata, remove selected fields, or send nothing. Only the explicit synthetic probe tests server-side masking. |

## Add a framework

1. Pick the [row contract](contracts/rows/) for the use case. In the example manifest set `evidence` to `turn`, `decision` or `task`. Declare the number of actions with `turns`. Use `delegation: cross-process` when worker processes share a job.
2. Drive the app through its normal interface. After checking its response, append one JSON object per action to the path in `CHECKER_EVIDENCE_FILE`, when set. Use the app's ID or thread key. Never copy the expected result from a span.
3. Run `pnpm --dir tools/checker run doctor <example-id>`, then the emulated and live checks from the [checker guide](README.md). Break a reply or change a route and confirm the run fails. Keep a new expectation in the driver or manifest when the observable action already exists.

| Record | Fields | Examples |
| --- | --- | --- |
| `turn` | `prompt` and `reply` are lowercase SHA-256 hex digests of the exact UTF-8 text. Include `id` for the app conversation ID or `group` for an opaque thread key. A multi-turn run needs one of these on every turn. `block` names the tag enclosing a prompt in a structured message. | [JS chat](../../examples/chat/js-ai-sdk/), [Laravel chat](../../examples/chat/laravel-ai/), [Pydantic AI](../../examples/chat/python-pydantic-ai/), [Eve](../../examples/channel-bot/js-eve/), [Mastra](../../examples/multi-agent/js-mastra/), [OpenAI Agents](../../examples/multi-agent/python-openai-agents/), [JS MCP](../../examples/mcp/js-mcp-sdk/), [FastMCP](../../examples/mcp/python-fastmcp/), [JS retrieval](../../examples/rag/js-ai-sdk-rag/), [LangChain](../../examples/rag/python-langchain/), [Neuron](../../examples/rag/php-neuron/) |
| `decision` | `choice` is the returned route or JSON `null` for a refusal. Include the ticket ID as `id` when available. | [AI SDK](../../examples/classifier/js-ai-sdk-decide/), [Laravel](../../examples/classifier/laravel-ai-classify/), [TypeSafe](../../examples/classifier/python-typesafe/) |
| `task` | `agents` lists distinct participants in one job, from the action the driver requested or the app's run history. Include `id` when known. | [Flue](../../examples/background/js-flue/), [Laravel queue](../../examples/background/laravel-ai-queue/), [PHP](../../examples/background/php-openai/), [Board](../../examples/multi-agent/js-board/), [coding factory](../../examples/coding-factory/js-pi-durable/) |
| `private` | Only `kind`. Selected by a content-off or opt-out policy. No ID, prompt, reply or digest. | Direct message, production job, opted-out customer |
| `tool-error` | A tool threw and the app returned no answer. Set `outcome: tool-error` on `tool-failure` with `tools: all`. The record must contain a failed call, and the sequence and statuses must match the trace. | [Mistral CLI](../../mistral-support/) |
| `error` | Only `kind`. Used when the provider failed, including when content is also off. | Provider-error scenarios |

In the example manifest, use `routing: { choice: department, gate: { field: for_support, minimum: 0.5 } }` to interpret the first decision. Omit `gate` for unconditional routing. The driver records the department the app returned. The checker applies the declared rule independently to both recorded decisions.

For chat tools that use only local data, `tool-io: in-memory` skips the database and HTTP parent check when the tool ran and no such spans exist. It requires `tools: all`. Any database or HTTP calls still have to sit under the tool.

When a driver observes tool calls, declare `tools: all` for the whole sequence or `tools: subset` for the calls visible to the driver. Each task or turn then needs a `tools` array of `{name, failed}` pairs. Each pair must match a separate span. The [MCP client](../../examples/mcp/js-mcp-sdk/client.ts) checks order, [Board](../../examples/multi-agent/js-board/worker.ts) checks ownership across processes and [Flue](../../examples/background/js-flue/scripts/scenario.mts) observes the result of posting a review. Other examples use their existing scenario and tool-span checks.

For example, a declined classification writes `{"kind":"decision","choice":null,"id":"ticket-42"}`. A direct message writes `{"kind":"private"}`. Missing lines, extra fields and the wrong record type fail the run. The checker deletes the temporary file. Digests permit comparison and are unsuitable for protecting guessable private text. Use synthetic data throughout. Local raw captures may contain content.

## Follow one answer through Sentry

- **SDK output** comes from Sentry Local in emulated runs and the forwarding receiver in live runs. The checker takes the first top-level agent's input and the final top-level agent's output. Where the agent omits a field, it uses that agent's own first or last model call. The [JS chat](../../examples/chat/js-ai-sdk/components/assistant/chat.tsx) displays text before and after tool calls separately. Conversation checks compare the last text step because that is the final answer. Earlier progress messages stay in the app history. This check makes no claim about the completeness of intermediate text or tool cards.
- **Hosted Sentry** receives the live envelopes through normal ingestion, including Relay. The checker reads back the trace and span IDs and requests each eligible conversation once per attempt. A missing indexed span can be retried. A different answer on the requested span fails. Private, error, decision and background records never trigger a transcript lookup.
- **Product reader** is optional. The [replay](scripts/conversations.spec.ts) asks a trusted Sentry checkout to extract messages from those same responses. It checks roles, order, turn count and text. An assistant message that carries a tool call and is followed by another assistant message is an intermediate step. A skipped replay says nothing about the deployed page. The other results concern API queries, with no browser test implied.
- **Application code** lists workarounds and choices from the [ledger](../../docs/system/ledger.md). A green run can depend on those extra lines.

An expected SDK omission may still work after ingestion. Use `hosted: required` on the corresponding expected failure once verified. A regression then fails the live run. The [Mastra entry](ledger/apps/multi-agent/js-mastra.yaml) also specifies `frontend: blank-reply`. Only one matching prompt with one blank answer qualifies. A crash, a different answer or a missing message fails. A matching answer signals recovery. See the [archived results by check](outcomes.md#earlier-results) for the evidence behind the exceptions.
