# Trace Neuron AI calls with the PHP SDK

> **Proposal** · [getsentry/sentry-php](https://github.com/getsentry/sentry-php). Keep as a draft.

Could the SDK offer an opt-in Neuron integration for agent runs, inference and tool events?

With sentry/sentry 4.40.0, four model requests produced only the CLI transaction in Sentry Local. Adding the application hooks yielded two chat spans, two embeddings, a tool, an agent and a database span.

Neuron AI 4.1.39 emits `InferenceStart`, `InferenceStop`, `ToolCalling` and `ToolCalled`. An application using sentry/sentry 4.40.0 has to turn these into Sentry spans itself.

<details>
<summary>Reproduce with Sentry Local</summary>

With PHP 8.4, PDO PostgreSQL, Docker, Composer, pnpm and Node 24 installed, run these commands in the agent tracing examples repository.

```sh
composer install --working-dir=examples/rag/php-neuron
pnpm --dir tools/checker install --frozen-lockfile
pnpm --dir tools/checker run check rag/php-neuron --mode emulated --scenario answer
```

In a local copy of `examples/rag/php-neuron/instrument.php`, keep the SDK initialization and change these three methods. Run the last command again and compare `calls.json` and `capture.ndjson` under `runs/examples/rag/php-neuron/answer/`.

```php
public function run(Agent $agent, UserMessage $question): string
{
    $root = \Sentry\startTransaction(TransactionContext::make()->setOp('cli.command')->setName('Bike shop support'));
    \Sentry\SentrySdk::getCurrentHub()->setSpan($root);
    try {
        return $agent->chat($question)->getMessage()->getContent();
    } finally {
        $root->finish();
    }
}

public function embed(string $model, Closure $request): HttpResponse
{
    return $request();
}

public function search(Closure $query): string
{
    return $query();
}
```

The embedding provider returns only vectors. The example reads token counts from Neuron's HTTP response because no inference event carries them.

</details>
