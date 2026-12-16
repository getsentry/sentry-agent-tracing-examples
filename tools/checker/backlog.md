# Examples to investigate

[Open reports](https://github.com/getsentry/sentry-agent-tracing-examples/issues?q=is%3Aissue+is%3Aopen) track the current status. Use the [hosted evidence](outcomes.md) to check user impact and the [release checks](ledger/retests.md) to verify fixes without workarounds.

| Report | Evidence or next check |
| --- | --- |
| [Flue delegated names](https://github.com/getsentry/sentry-agent-tracing-examples/issues/7) | The lead name still appears for every agent. Retest the [delegate fix](https://github.com/getsentry/sentry-javascript/pull/27453) once released. |
| [Flue conversations](https://github.com/getsentry/sentry-agent-tracing-examples/issues/8) | Each review has three IDs. Decide whether a shared view should group independent tasks. |
| [Flue metrics](https://github.com/getsentry/sentry-agent-tracing-examples/issues/10) | The current adapter checks traces. Reproduce metrics with an OpenTelemetry meter provider as the control. |
| [Streaming provider failures](https://github.com/getsentry/sentry-agent-tracing-examples/issues/11) | The app still captures the error in its handler. [Remove the handler in isolation](../../docs/system/drafts/streamtext-provider-error-not-captured.md) when retesting. |
| [Empty tool error payload](https://github.com/getsentry/sentry-agent-tracing-examples/issues/12) | Inspect the serialized result in the current SDK and check what a reader can recover from it. |
| [Migration defaults](https://github.com/getsentry/sentry-agent-tracing-examples/issues/14) | Check the suggested v10 defaults against the v11 frame context and GraphQL settings. |
| [Tool failure reason](https://github.com/getsentry/sentry-agent-tracing-examples/issues/15) | The status shows failure. Decide whether a type is needed for grouping in the [shared discussion](https://github.com/getsentry/sentry-javascript/discussions/27457). |
| [Conversation on errors](https://github.com/getsentry/sentry-agent-tracing-examples/issues/17) | Tagged errors were searchable. Compare an unmodified SDK with the explicit tag on the same example. |
| [Browser timing](https://github.com/getsentry/sentry-agent-tracing-examples/issues/19) | Reproduce missing labels and parentage in a browser. Proving a streamed span arrived does not test those timings. |
| [Ignored spans](https://github.com/getsentry/sentry-agent-tracing-examples/issues/23) | Compare filters at span creation and completion with a name that changes during the request. |
| [Content recording override](https://github.com/getsentry/sentry-agent-tracing-examples/issues/24) | With SDK-wide content off, [AI SDK 6 sent text when telemetry was enabled](#content-recording). The AI SDK 7 run kept it off. Limit the report to the affected versions. |
| [Manually created AI spans](https://github.com/getsentry/sentry-agent-tracing-examples/issues/25) | The [manual OpenTelemetry span](#content-recording) kept the text supplied by the app. Omit sensitive attributes where the span is created. |
| [Cloudflare build workarounds](https://github.com/getsentry/sentry-agent-tracing-examples/issues/40) | Retest the [Vite integration](https://github.com/getsentry/sentry-javascript/pull/27317) on a disposable factory build. |
| [Who pays for a factory run](https://github.com/getsentry/sentry-agent-tracing-examples/issues/61) | This needs a product decision about shared and individual model accounts. Trace checks cannot decide it. |

## Content recording

On 16 December 2026 we ran a synthetic streaming model inside a parent span and inspected the envelopes in Sentry Local. With `dataCollection.genAI` set to `{ inputs: false, outputs: false }`, we checked for both the prompt and reply before hosted scrubbing. Enabling both options made the two strings visible in every version tested.

- With `ai@6.0.347` and `@sentry/node` 10.70.0 or 11.27.0, `streamText` sent both strings with `experimental_telemetry: { isEnabled: true }`. Omitting the option or setting `recordInputs` and `recordOutputs` to false on the call kept both out. The original report's `telemetry` spelling did not reproduce this on v6.
- With `ai@7.1.5` and `@sentry/node` 11.27.0, `telemetry: { isEnabled: true }` kept both strings out. The model and agent spans still arrived.
- On both Node SDK versions, writing message attributes directly on an OpenTelemetry span sent both strings. Omitting the attributes kept the span and dropped the text. The v11 run enabled OpenTelemetry setup explicitly. Treat the SDK option as a control for integrations. Check custom spans separately.

## Previous decisions

The [original review](https://github.com/getsentry/sentry-agent-tracing-examples/blob/0680c9a7e54afcd5b30e21acf1d62812b14f42ab/tools/checker/backlog.md#closed) records the eight resolved or retired reports. The [archived reproductions](https://github.com/getsentry/sentry-agent-tracing-examples/tree/0680c9a7e54afcd5b30e21acf1d62812b14f42ab/docs/system/drafts) include the three setup questions we dropped (Python masking, Next.js error boundaries and TypeSafe registration) and the merged fixes for [Flue shutdown](https://github.com/getsentry/sentry-javascript/pull/27449), [Laravel classification failures](https://github.com/getsentry/sentry-laravel/pull/1315) and [Laravel model failures](https://github.com/getsentry/sentry-laravel/pull/1316).
