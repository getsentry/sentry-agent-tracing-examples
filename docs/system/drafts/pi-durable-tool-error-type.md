# A failed pi-durable tool span lacks error.type

[Draft SDK fix](https://github.com/getsentry/sentry-javascript/pull/27475) pending the [failure type discussion](https://github.com/getsentry/sentry-javascript/discussions/27457).
Tested with `@sentry/cloudflare` 11.26.0 and `@earendil-works/pi-durable` 1.8.0.

## Reproduce

With Docker running, install the checker and the [coding factory](../../../examples/coding-factory/js-pi-durable/README.md).
From the repository root run

```sh
pnpm --dir tools/checker check examples/coding-factory/js-pi-durable --scenario tool-failure
```

The fixer runs `git commit` with the built-in bash tool. A hook in the disposable
repository rejects the first commit. The fixer retries successfully and submits the fix.

## Observed and expected

The `gen_ai.execute_tool` span for bash has error status and
`sentry.status.message=internal_error` but lacks `error.type`.
The SDK's pi-durable `finishToolCall` sets the status for an error result.
Please also attach a stable error type for grouping, without recording the command or stderr as the type.
The check should pass for the failed call even though the agent succeeded.
