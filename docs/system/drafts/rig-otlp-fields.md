# Rig tool failures and token counts in OpenTelemetry

Draft evidence for two separate interoperability questions. No issue filed.

- **Rig**. Could a failed lookup also set the OpenTelemetry error status and `error.type`? The agent successfully explains the missing item, but the underlying tool failed. We saw `gen_ai.tool.error.type` on that call.
- **tracing-opentelemetry**. Can the bridge preserve unsigned token counts that fit in a signed integer? Rig 0.47.2 records `u64`. The bridge in 0.34.0 handles `i64` directly. For `u64`, tracing-core 0.1.37 defaults to `record_debug`, which the bridge formats as text.

<details>
<summary>Reproduce with rig-core and rig-agent 0.47.2</summary>

Use the [dispatch worker](../../../examples/background/rust-rig/README.md). In the Collector transform keep the job ID and remove the four statements converting usage and errors. Keep redaction enabled. Run `tool-failure` with the scripted model. The checker rejected the token types and found no failed tool. Restore the statements and compare the numeric totals and failed span to the application record.

For provider failures, use Rig’s default `.client()` in place of the `.connect(...)` call. Rebuild and run `provider-error` offline. The provider returned HTTP 500. The worker reported the failure, yet the exported chat span had success status and no usage. The example wraps non-streaming requests to mark that span as failed.

The offline `scrub-probe` also yielded strings with redaction bypassed and no conversions, including `"127"` input tokens on the first call. Hosted Sentry supplies the tool’s caller. The missing local name merits no separate request. These runs did not establish a reasoning-token bug.
</details>
