# Go ADK jobs split across conversation searches

Draft evidence for google/adk-go and Sentry ingest. Keep the two questions separate. No issue filed.

1. Can ADK carry the current session ID onto its model and tool spans? The agent had it but all six calls from two stock checks lacked it.
2. Can Sentry index the nested OpenTelemetry message values emitted by ADK? The first model calls both contained a user role locally. Neither had one in the hosted search. Encoding the same values as JSON strings made both searchable.

<details>
<summary>Reproduce with ADK v2.9.0, OpenTelemetry Go v1.47.0 and sentry-go v0.50.1</summary>

Follow the [worker setup](../../../examples/background/go-adk/README.md). In the tracer provider, replace `sdktrace.WithSpanProcessor(jobSpans{sdktrace.NewBatchSpanProcessor(exporter)})` with `sdktrace.WithBatcher(exporter)`. Rebuild and run the development jobs. Compare conversation IDs and the first model span's input in the local OTLP capture with [the original hosted trace](https://sentry-developer-experience.sentry.io/explore/traces/trace/bc35674ef1258d1744bdca6c3452d413/). Restore the processor and compare with [the corrected trace](https://sentry-developer-experience.sentry.io/explore/traces/trace/09817c3baf67f7dd065282df7ae24736/).

The data establishes a difference between export and search. It does not locate the ingest stage responsible. No request about missing child agent names is warranted because hosted Sentry already attributed all six calls.
</details>
