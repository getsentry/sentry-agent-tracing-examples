# Trace Chat Completions calls made with openai-php/client

> **Proposal** · [getsentry/sentry-php](https://github.com/getsentry/sentry-php). The SDK has no built-in integration for this client. Keep as a draft until there is demand for one.

Could a PHP application opt into model spans for `openai-php/client`? The application knows where a job, an agent and a tool start. The client already knows the model name, token counts and request boundaries.

<details>
<summary>What the parcel example showed</summary>

With `sentry/sentry` 4.40.0 and `openai-php/client` 0.22.0, three CLI jobs made six Chat Completions requests. Initializing Sentry with tracing at 100% delivered no spans to Sentry Local. The CLI has no automatic transaction either.

In the [parcel example](https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/background/php-openai), keep the application transaction, agent and lookup spans. Replace the `aiSpan('chat', …)` wrapper with the direct `$client->chat()->create(…)` call. From the repository root run with PHP 8.3+, Composer, Node 24 and pnpm.

```sh
composer install --working-dir=examples/background/php-openai
pnpm --dir tools/checker install --frozen-lockfile
pnpm --dir tools/checker run check background/php-openai --mode emulated
```

Compare recorded requests with the delivered spans in `runs/examples/background/php-openai/run/`. With only that wrapper removed, both CLI traces and their tools arrived but Sentry Local received zero chat spans for four recorded requests. The manual wrapper supplies one `gen_ai.chat` span per request. An integration could populate those spans and honor the SDK's input and output collection settings.

</details>
