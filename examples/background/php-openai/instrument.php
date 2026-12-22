<?php

use OpenAI\Responses\Chat\CreateResponse;
use Sentry\SentrySdk;
use Sentry\State\IsolationScope;
use Sentry\Tracing\SpanContext;
use Sentry\Tracing\SpanStatus;
use Sentry\Tracing\TransactionContext;

\Sentry\init([
    'dsn' => getenv('SENTRY_DSN') ?: null,
    'traces_sample_rate' => 1.0,
    'enable_logs' => true,
]);

// sentry-manual: cli-root, agent-span
function runJob(Closure $job): string
{
    $root = \Sentry\startTransaction(TransactionContext::make()->setName('audit-parcel')->setOp('cli.command'));
    SentrySdk::getIsolationScope()->setSpan($root);
    try {
        return aiSpan('invoke_agent', 'parcel-auditor', [], $job);
    } catch (Throwable $error) {
        $root->setStatus(SpanStatus::internalError());
        throw $error;
    } finally {
        $root->finish();
    }
}

// sentry-manual: model-spans
function messagesJson(array $messages): string
{
    return json_encode(array_map(function ($message) {
        $parts = [];
        if ($message['role'] === 'tool') {
            $parts[] = ['type' => 'tool_call_response', 'id' => $message['tool_call_id'], 'response' => $message['content']];
        } elseif ($message['content'] !== null) {
            $parts[] = ['type' => 'text', 'content' => $message['content']];
        }
        foreach ($message['tool_calls'] ?? [] as $call) {
            $parts[] = [
                'type' => 'tool_call',
                'id' => $call['id'],
                'name' => $call['function']['name'],
                'arguments' => json_decode($call['function']['arguments']),
            ];
        }
        return ['role' => $message['role'], 'parts' => $parts];
    }, $messages), JSON_THROW_ON_ERROR);
}

// sentry-manual: agent-span, conversation-id
function aiSpan(string $operation, string $name, array $data, Closure $work): mixed
{
    $context = SpanContext::make()
        ->setOp("gen_ai.$operation")
        ->setDescription("$operation $name")
        ->setData([
            'gen_ai.operation.name' => $operation,
            'gen_ai.agent.name' => 'parcel-auditor',
            'gen_ai.conversation.id' => (string) SentrySdk::getIsolationScope()->getSpan()->getTraceId(),
        ] + $data);

    // sentry-manual: agent-span, tool-spans
    return \Sentry\trace(function (IsolationScope $scope) use ($work, $operation) {
        $span = $scope->getSpan();
        try {
            $result = $work();
        } catch (Throwable $error) {
            $span->setStatus(SpanStatus::internalError());
            $span->setData(['error.type' => $error::class]);
            throw $error;
        }

        // sentry-manual: model-spans
        if ($result instanceof CreateResponse) {
            $span->setData([
                'gen_ai.response.model' => $result->model,
                'gen_ai.usage.input_tokens' => $result->usage->promptTokens,
                'gen_ai.usage.output_tokens' => $result->usage->completionTokens,
                'gen_ai.output.messages' => messagesJson([$result->choices[0]->message->toArray()]),
            ]);
        }

        // sentry-manual: tool-spans, agent-span
        if ($operation === 'execute_tool') {
            $span->setData(['gen_ai.tool.call.result' => $result]);
        }
        $span->setStatus(SpanStatus::ok());
        return $result;
    }, $context);
}
