# Rig tool failures and token counts in OpenTelemetry

Draft interoperability question for Rig. No issue filed.

Could Rig export numeric usage and mark a failed tool span with error status and `error.type`? A stock lookup can fail even when the agent successfully explains the missing item.

<details>
<summary>Reproduce with rig-core and rig-agent 0.47.2</summary>

Use the [dispatch worker](../../../examples/background/rust-rig/README.md). In the Collector transform keep the job ID and remove the four statements converting usage and errors. Keep redaction enabled. Run `tool-failure` with the scripted model. Inspect the raw attributes on the model call and the failing `locate` call. Usage arrived as strings and the tool reported `gen_ai.tool.error.type`. Restore the statements and compare the numeric totals and failed span to the application record.

Hosted Sentry supplies the tool's caller. The missing local name merits no separate request. These runs did not establish a reasoning-token bug.
</details>
