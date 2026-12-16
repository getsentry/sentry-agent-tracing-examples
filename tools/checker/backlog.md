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
| [Content recording override](https://github.com/getsentry/sentry-agent-tracing-examples/issues/24) | Rerun the OpenTelemetry path separately. AI SDK 7’s native events alone cannot establish what the older path does. |
| [Manually created AI spans](https://github.com/getsentry/sentry-agent-tracing-examples/issues/25) | Check the outgoing envelope with content disabled and manual attributes before recommending a privacy setting. |
| [Cloudflare build workarounds](https://github.com/getsentry/sentry-agent-tracing-examples/issues/40) | Retest the [Vite integration](https://github.com/getsentry/sentry-javascript/pull/27317) on a disposable factory build. |
| [Who pays for a factory run](https://github.com/getsentry/sentry-agent-tracing-examples/issues/61) | This needs a product decision about shared and individual model accounts. Trace checks cannot decide it. |

## Previous decisions

The [original review](https://github.com/getsentry/sentry-agent-tracing-examples/blob/0680c9a7e54afcd5b30e21acf1d62812b14f42ab/tools/checker/backlog.md#closed) records the eight resolved or retired reports. The [archived reproductions](https://github.com/getsentry/sentry-agent-tracing-examples/tree/0680c9a7e54afcd5b30e21acf1d62812b14f42ab/docs/system/drafts) include the three setup questions we dropped (Python masking, Next.js error boundaries and TypeSafe registration) and the merged fixes for [Flue shutdown](https://github.com/getsentry/sentry-javascript/pull/27449), [Laravel classification failures](https://github.com/getsentry/sentry-laravel/pull/1315) and [Laravel model failures](https://github.com/getsentry/sentry-laravel/pull/1316).
