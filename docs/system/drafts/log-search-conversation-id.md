# A conversation ID appears in log details but cannot find the log

> **Draft** · Start with [Relay](https://github.com/getsentry/relay) and confirm ownership with the Logs team.

A support agent has a conversation ID and wants the logs from every turn. Filtering Logs by that ID returns nothing. Opening each trace individually finds the logs, with the right ID in their details.

## Reproduce

1. Send a log inside a trace with a string attribute `gen_ai.conversation.id` and a distinct value like `support-case-42`. Set the same conversation ID on an AI span. The [example](https://github.com/getsentry/sentry-agent-tracing-examples/blob/5fc6881ada84aa6b61be9ae5eb16d93f4e9846d6/examples/channel-bot/js-eve/agent/tools/present_meal_options.ts#L156-L164) uses `@sentry/node` 11.24.0 and supplies the attribute explicitly.
2. In Logs, filter by the trace ID. Wait for the log to appear and confirm the value in its details. Keep the project and time range unchanged.
3. Add `has:gen_ai.conversation.id` to the trace filter. Try `gen_ai.conversation.id:"support-case-42"` both with and without the trace filter. Use the actual value from step 1. The log should stay in the results.

On December 16, 2026, we found 20 logs across seven traces and four synthetic conversations. All 20 matched by trace, all 20 had the correct ID in their details, and zero matched by conversation ID. Filtering by user ID within each trace found all 20. Filtering Spans by conversation ID worked on every trace.

## Possible cause

[Relay builds a log item](https://github.com/getsentry/relay/blob/4a9e441c944aef5e854a24c6fbaf78615a3e637e/relay-server/src/processing/logs/store.rs#L66-L81) with the attributes but leaves its separate conversation ID field unset. [Snuba resolves that search key](https://github.com/getsentry/snuba/blob/3ff5d1212d7a4dbe61d8e8bc5aab2921a7cbdb6e/snuba/protos/common.py#L65-L69) to [a dedicated column](https://github.com/getsentry/snuba/blob/3ff5d1212d7a4dbe61d8e8bc5aab2921a7cbdb6e/rust_snuba/src/processors/eap_items.rs#L411-L422). Does the log ingestion path need to populate that field when the attribute is present? The search result is reproducible. We haven’t verified the deployed service revisions.
