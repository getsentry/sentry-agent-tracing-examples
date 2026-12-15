<?php

use GuzzleHttp\Client;

require __DIR__.'/vendor/autoload.php';
require __DIR__.'/instrument.php';

function checkParcel(string $parcel): string
{
    return match ($parcel) {
        'P1042' => 'Delivered',
        'P1093' => 'Delayed',
        default => throw new OutOfBoundsException('Parcel not found.'),
    };
}

function audit(string $parcel): string
{
    $client = OpenAI::factory()
        ->withApiKey(getenv('OPENROUTER_API_KEY'))
        ->withBaseUri(getenv('MODEL_BASE_URL') ?: 'https://openrouter.ai/api/v1')
        ->withHttpClient(new Client(['timeout' => 60]))
        ->make();
    $model = getenv('OPENROUTER_MODEL') ?: 'anthropic/claude-haiku-5.5';
    $messages = [
        ['role' => 'system', 'content' => 'Check the parcel once. Report its status verbatim and recommend the next action in one sentence. For a missing parcel, say "not found".'],
        ['role' => 'user', 'content' => "Audit parcel $parcel."],
    ];
    $lookup = [
        'type' => 'function',
        'function' => [
            'name' => 'checkParcel',
            'description' => 'Look up a parcel in the carrier manifest.',
            'parameters' => [
                'type' => 'object',
                'properties' => ['parcel' => ['type' => 'string']],
                'required' => ['parcel'],
            ],
        ],
    ];

    // One lookup, then a recommendation based on the result.
    foreach (['required', 'none'] as $choice) {
        // sentry-manual: model-spans
        $response = aiSpan('chat', $model, [
            'gen_ai.provider.name' => 'openrouter',
            'gen_ai.request.model' => $model,
            'gen_ai.input.messages' => messagesJson($messages),
        ], fn () => $client->chat()->create([
            'model' => $model,
            'messages' => $messages,
            'tools' => [$lookup],
            'tool_choice' => $choice,
            'provider' => ['data_collection' => 'deny'],
        ]));
        $message = $response->choices[0]->message;
        if ($choice === 'none') {
            return $message->content;
        }

        $call = $message->toolCalls[0] ?? null;
        if (count($message->toolCalls) !== 1 || $call->function->name !== 'checkParcel') {
            throw new UnexpectedValueException('Expected one parcel lookup.');
        }
        $arguments = json_decode($call->function->arguments, true, flags: JSON_THROW_ON_ERROR);
        if ($arguments['parcel'] !== $parcel) {
            throw new UnexpectedValueException('The requested parcel did not match the job.');
        }
        try {
            // sentry-manual: tool-spans
            $result = aiSpan('execute_tool', $call->function->name, [
                'gen_ai.tool.name' => $call->function->name,
                'gen_ai.tool.call.id' => $call->id,
                'gen_ai.tool.call.arguments' => $call->function->arguments,
            ], fn () => checkParcel($arguments['parcel']));
        } catch (OutOfBoundsException $e) {
            $result = $e->getMessage();
        }
        $messages[] = $message->toArray();
        $messages[] = ['role' => 'tool', 'tool_call_id' => $call->id, 'content' => $result];
    }
}

echo runJob(fn () => audit($argv[1])).PHP_EOL; // sentry-manual: cli-root
