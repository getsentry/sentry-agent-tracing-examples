# Examples issue review, 15 December 2026

Of 22 open reports, six were resolved for the current examples and two concerned retired setups. Fourteen remain open. [Hosted observations](outcomes.md) distinguish what users can find from the fields an SDK sends. The [release checks](ledger/retests.md) test fixes separately from application workarounds.

## Still open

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

## Closed

These decisions cover this repository. Each issue preserves the original report and links to the verification or reason for retirement.

| Report | Reason |
| --- | --- |
| [Eve duplicate spans](https://github.com/getsentry/sentry-agent-tracing-examples/issues/4) | Ten calls produced ten model spans with the single SDK integration. |
| [Eve agent labels](https://github.com/getsentry/sentry-agent-tracing-examples/issues/6) | The function ID identifies all 13 agent calls in the sampled thread. Child calls remain separate. |
| [Flue string tool results](https://github.com/getsentry/sentry-agent-tracing-examples/issues/9) | The current integration sent the string on the standard result field. |
| [Browser streaming setup](https://github.com/getsentry/sentry-agent-tracing-examples/issues/18) | The v11 browser control delivered a span without an extra integration. No v10 backport is planned here. |
| [OpenTelemetry provider setup](https://github.com/getsentry/sentry-agent-tracing-examples/issues/20) | The [v11 migration guide](https://github.com/getsentry/sentry-javascript/blob/11.27.0/MIGRATION.md#L88-L156) documents the provider choices. |
| [Partial data collection settings](https://github.com/getsentry/sentry-agent-tracing-examples/issues/21) | Changing only user information left all 11 other categories unchanged in the v11 control. |
| [Unwrapped span callback](https://github.com/getsentry/sentry-agent-tracing-examples/issues/22) | The v11 control delivered the callback’s attribute on a streamed span. |
| [Eve versus OTLP](https://github.com/getsentry/sentry-agent-tracing-examples/issues/27) | The separate comparison app was retired. Its observations remain historical. |
