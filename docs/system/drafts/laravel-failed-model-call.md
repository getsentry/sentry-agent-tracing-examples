# When a `laravel/ai` agent run fails, its model-call spans record no input messages, and earlier successful calls lose their reply and token usage too

**Target repo:** `getsentry/sentry-laravel`
**Status:** draft (do not file without repo owner approval)
**Kind:** bug
**Versions:** sentry-laravel 4.31.0 (same code on `master` and the `5.x` branch), laravel/ai 1.6.0; checked 2026-12-11

## Problem
When a model request fails during a `laravel/ai` agent run, none of the run's `gen_ai.chat` spans get `gen_ai.input.messages`, even with prompt recording on. Calls in the same run that succeeded before the failure (for example the call that asked for a tool) also lose their output messages and token usage. The run that failed is the one a developer most needs to read. Only the parent `gen_ai.invoke_agent` span keeps the prompt. No existing issue found. Open PR [#1287](https://github.com/getsentry/sentry-laravel/pull/1287) changes failed tool and embeddings spans in the same integration; it is separate from this.

## Steps to reproduce
`config/sentry.php`: `'traces_sample_rate' => 1.0, 'data_collection' => ['gen_ai' => ['inputs' => true, 'outputs' => true]]`. `config/ai.php`: `'default' => 'openrouter'`, with an `openrouter` provider (any key; the requests are faked).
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
Call `GET /ask/first` and `GET /ask/after-tool`. Both fail with HTTP 500. Open each transaction.
Example: https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/chat/laravel-ai (its `provider-error` scenario)

## Expected
1. The failed `gen_ai.chat` span has `gen_ai.input.messages` with the user's prompt, and an error status.
2. The first `gen_ai.chat` span has its input, the tool call as `gen_ai.output.messages`, and token usage (20 in, 5 out). The second has the input it sent (prompt, tool call, tool result) and an error status.

## Actual
1. The `gen_ai.chat` span has an error status, model, provider and agent name, but no `gen_ai.input.messages`.
2. Neither `gen_ai.chat` span has input, output or token usage. The `execute_tool` span is complete.

In both, the `gen_ai.invoke_agent` span has the prompt and `gen_ai.system_instructions`. (Read from the 4.31.0 source; the faked requests above were not run.)

## Cause
Chat spans start in `handleHttpRequestSending` with no messages ([AiIntegration.php#L263-L310](https://github.com/getsentry/sentry-laravel/blob/4.31.0/src/Sentry/Laravel/Features/AiIntegration.php#L263-L310)). Messages, outputs and usage are added only by `enrichChatSpansWithStepData()` ([#L541-L597](https://github.com/getsentry/sentry-laravel/blob/4.31.0/src/Sentry/Laravel/Features/AiIntegration.php#L541-L597)), from the finished `AgentResponse`, which is called only from `handleAgentPromptedForTracing` on success ([#L220](https://github.com/getsentry/sentry-laravel/blob/4.31.0/src/Sentry/Laravel/Features/AiIntegration.php#L220)). `handleAgentFailedForTracing` ends the spans without it ([#L244-L261](https://github.com/getsentry/sentry-laravel/blob/4.31.0/src/Sentry/Laravel/Features/AiIntegration.php#L244-L261)). A fix: set the input when each chat span starts, and the output and usage when each step completes (laravel/ai dispatches per-step events), instead of at the end of the run.

## Workaround
None.

## Who it affects
Laravel apps using `laravel/ai` agents with tracing and `data_collection.gen_ai.inputs` on, whenever a model call fails (provider outages, rate limits, bad keys, timeouts, invalid requests).
