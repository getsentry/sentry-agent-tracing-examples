# A failed Laravel AI call loses messages and usage from earlier steps

> **Fix** · [getsentry/sentry-laravel](https://github.com/getsentry/sentry-laravel).
> Both failure paths reproduced with fake provider replies. A fix needs tests for both.

---

When the second model call fails after a successful tool call, both chat spans lack messages and usage. The parent still has the prompt and the tool span is complete. A failure on the first call also leaves that chat span without input.

Record each request’s input when sent and each successful step’s output and usage when available. Respect the content settings even on failure.

<details>
<summary>Reproduce locally</summary>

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

Use PHP 8.4, `sentry/sentry-laravel` 4.31.0, `sentry/sentry` 4.40.0 and `laravel/ai` 1.6.0. Set `traces_sample_rate` to `1.0` and clear cached configuration before starting the app. Set `data_collection.gen_ai.inputs` and `outputs` to `true`. Select OpenRouter as the default provider with a dummy key. The HTTP client is faked. Split the code at the file comments.

```php
// app/Ai/SupportAssistant.php
namespace App\Ai;
use Illuminate\Contracts\JsonSchema\JsonSchema;
use Laravel\Ai\Contracts\{Agent, HasTools, Tool};
use Laravel\Ai\Promptable;
use Laravel\Ai\Tools\Request;

class SupportAssistant implements Agent, HasTools {
    use Promptable;
    public function instructions(): string { return 'You are a store support assistant.'; }
    public function tools(): array { return [new GetOrder]; }
}
class GetOrder implements Tool {
    public function description(): string { return 'Look up an order by its number.'; }
    public function schema(JsonSchema $schema): array { return ['order_id' => $schema->string()->required()]; }
    public function handle(Request $request): string { return '{"id": "1029", "status": "shipped"}'; }
}

// routes/web.php
use App\Ai\SupportAssistant;
use Illuminate\Support\Facades\Http;

Route::get('/ask/{scenario}', function (string $scenario) {
    $toolCall = ['model' => 'm', 'usage' => ['prompt_tokens' => 20, 'completion_tokens' => 5], 'choices' => [[
        'finish_reason' => 'tool_calls', 'message' => ['role' => 'assistant', 'content' => null, 'tool_calls' => [[
            'id' => 'call_1', 'type' => 'function', 'function' => ['name' => 'GetOrder', 'arguments' => '{"order_id":"1029"}']]]]]]];
    $error = Http::response(['error' => ['code' => 400, 'message' => 'Invalid request']], 400);
    Http::fake(['openrouter.ai/*' => $scenario === 'first'
        ? Http::sequence()->pushResponse($error)                         // 1: the first model call fails
        : Http::sequence()->push($toolCall)->pushResponse($error)]);     // 2: tool call succeeds, next call fails
    return (new SupportAssistant)->prompt('Where is order 1029?')->text;
});
```

Request `/ask/first` and `/ask/after-tool`. Both return HTTP 500. In the second trace the first chat should retain the tool call and its 20 input and 5 output tokens. The failed call should retain its input and error status.

[Message enrichment](https://github.com/getsentry/sentry-laravel/blob/4.31.0/src/Sentry/Laravel/Features/AiIntegration.php#L541-L597) currently depends on a successful final response. [The failure handler](https://github.com/getsentry/sentry-laravel/blob/4.31.0/src/Sentry/Laravel/Features/AiIntegration.php#L244-L261) ends the run without that step.

</details>
