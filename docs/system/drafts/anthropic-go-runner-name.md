# Can callers name the Anthropic Go tool runner?

Draft feature request for anthropics/anthropic-sdk-go. No issue filed.

I can group the order assistant by conversation but cannot filter its model and tool calls by agent. Can the tool runner accept a name for its invoke_agent span?

<details>
<summary>Reproduce with v2.26.0</summary>

Follow the [Go chat setup](../../../examples/chat/go-anthropic/README.md) and run `two-turns`. Inspect the outgoing agent spans and the hosted trace. All three turns have their own agent span. None has a searchable agent name or function ID. The tool name identifies the operation, not which assistant asked for it.

The caller knows the assistant name. This is an API request, not a claim that the SDK discarded a supplied name.
</details>
