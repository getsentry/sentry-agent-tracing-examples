# Choose whether to record AI messages per PHP request

> **Hold** · [getsentry/sentry-php](https://github.com/getsentry/sentry-php).
> The documented options are booleans. A callback would extend the API. Use explicit false when content must stay private.

---

A long-lived worker may serve requests with different content policies. Could PHP support a request-scoped decision for `data_collection.gen_ai.inputs` and `outputs` without changing shared client settings?

The current resolver accepts booleans. It ignored an unsupported callback, logged a debug notice and fell back to `true`.

<details>
<summary>Check the current options</summary>

Start [Sentry Local](https://cli.sentry.dev/commands/local/) in one terminal. Use a free port.

```sh
sentry local serve --host 127.0.0.1 --port 8969 --format json --attributes
```

In a second terminal, use a local DSN so the SDK sends only to this receiver.

```sh
unset SENTRY_SPOTLIGHT
export SENTRY_DSN=http://public@127.0.0.1:8969/1
export SENTRY_LARAVEL_DSN="$SENTRY_DSN"
```

Use synthetic data only. With `sentry/sentry` 4.40.0 and 5.0.0, try the following invalid configuration in a disposable app. Inspect [option resolution](https://github.com/getsentry/sentry-php/blob/4.40.0/src/OptionsResolver.php#L208-L220) and the effective values. Avoid caching the closure in Laravel.

```php
$off = function () { error_log('callback ran'); return false; };
// Set this as the data_collection option
['gen_ai' => ['inputs' => $off, 'outputs' => $off]];
```

Both flags resolved to true without calling the function. With the [Laravel chat example](https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/chat/laravel-ai), `sentry/sentry` 4.40.0, `sentry/sentry-laravel` 4.31.0 and `laravel/ai` 1.6.0, a synthetic turn produced three spans with messages. Setting both values to boolean `false` produced zero spans with messages.

</details>
