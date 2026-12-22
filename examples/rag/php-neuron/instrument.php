<?php

declare(strict_types=1);

use NeuronAI\Agent\Agent;
use NeuronAI\Agent\Observability\InferenceStart;
use NeuronAI\Agent\Observability\InferenceStop;
use NeuronAI\Agent\Observability\ToolCalled;
use NeuronAI\Agent\Observability\ToolCalling;
use NeuronAI\Chat\Messages\UserMessage;
use NeuronAI\HttpClient\HttpResponse;
use NeuronAI\Tools\ToolOutput;
use Sentry\State\IsolationScope;
use Sentry\Tracing\Span;
use Sentry\Tracing\SpanContext;
use Sentry\Tracing\SpanStatus;
use Sentry\Tracing\TransactionContext;

final class ShopTrace
{
    // sentry-manual: neuron-spans, opt-out
    private Span $agent;
    private ?Span $step = null;
    private string $userId;
    private string $threadId;

    // A sampler only controls traces. Disable delivery as well for errors and logs.
    // sentry-manual: opt-out
    public function __construct(string $rider, bool $optedOut)
    {
        \Sentry\init([
            'dsn' => $optedOut ? false : getenv('SENTRY_DSN'),
            'traces_sampler' => static fn () => $optedOut ? 0.0 : 1.0,
            'enable_logs' => true,
        ]);
        $this->userId = hash('sha256', $rider);
        \Sentry\configureIsolationScope(fn (IsolationScope $scope) => $scope->setUser(['id' => $this->userId]));
    }

    // sentry-manual: neuron-spans, conversation-id, opt-out
    private function child(Span $parent, string $operation, string $name, array $data = []): Span
    {
        return $parent->startChild(SpanContext::make()
            ->setOp("gen_ai.$operation")
            ->setDescription("$operation $name")
            ->setData([
                'gen_ai.operation.name' => $operation,
                'gen_ai.agent.name' => 'bike-support',
                'gen_ai.conversation.id' => $this->threadId,
                'user.id' => $this->userId,
            ] + $data));
    }

    // sentry-manual: cli-trace, neuron-spans
    public function run(Agent $agent, UserMessage $question): string
    {
        $root = \Sentry\startTransaction(TransactionContext::make()->setOp('cli.command')->setName('Bike shop support'));
        $this->threadId = $agent->getThreadId();
        $this->agent = $this->child($root, 'invoke_agent', 'bike-support');
        $agent->subscribe(InferenceStart::class, $this->startChat(...))
            ->subscribe(InferenceStop::class, $this->endChat(...))
            ->subscribe(ToolCalling::class, $this->startTool(...))
            ->subscribe(ToolCalled::class, $this->endTool(...));
        try {
            return $agent->chat($question)->getMessage()->getContent();
        } catch (Throwable $error) {
            foreach ([$root, $this->agent, $this->step] as $span) {
                $span?->setStatus(SpanStatus::internalError())->setData(['error.type' => $error::class]);
            }
            $this->step?->finish();
            throw $error;
        } finally {
            $this->agent->finish();
            $root->finish();
        }
    }

    // Only the rider's question goes into the transcript, never the tool's note.
    // sentry-manual: neuron-spans
    private function startChat(InferenceStart $event): void
    {
        $this->step = $this->child($this->agent, 'chat', CHAT_MODEL, [
            'gen_ai.provider.name' => 'openrouter',
            'gen_ai.request.model' => CHAT_MODEL,
        ]);
        if ($event->message::class === UserMessage::class) {
            $this->step->setData(['gen_ai.input.messages' => json_encode([
                ['role' => 'user', 'content' => $event->message->getContent()],
            ], JSON_THROW_ON_ERROR)]);
        }
    }

    // sentry-manual: neuron-spans
    private function endChat(InferenceStop $event): void
    {
        $message = $event->response->message();
        $response = json_decode($event->response->body(), true, flags: JSON_THROW_ON_ERROR);
        $this->step->setData([
            'gen_ai.response.model' => $response['model'],
            'gen_ai.usage.input_tokens' => $message->getUsage()->inputTokens,
            'gen_ai.usage.output_tokens' => $message->getUsage()->outputTokens,
        ]);
        if ($message->getContent()) {
            $this->step->setData(['gen_ai.output.messages' => json_encode([
                ['role' => 'assistant', 'content' => $message->getContent()],
            ], JSON_THROW_ON_ERROR)]);
        }
        $this->step->finish();
        $this->step = null;
    }

    // sentry-manual: neuron-spans
    private function startTool(ToolCalling $event): void
    {
        $name = $event->tool->getName();
        $this->step = $this->child($this->agent, 'execute_tool', $name, ['gen_ai.tool.name' => $name]);
    }

    // sentry-manual: neuron-spans
    private function endTool(ToolCalled $event): void
    {
        $result = $event->tool->hasResult() ? $event->tool->getResult() : null;
        if ($result === null || ($result instanceof ToolOutput && $result->isError())) {
            $this->step->setStatus(SpanStatus::internalError())->setData(['error.type' => 'tool_error']);
        }
        $this->step->finish();
        $this->step = null;
    }

    // Neuron returns vectors without token counts. Read usage from the provider response.
    // sentry-manual: neuron-spans
    public function embed(string $model, Closure $request): HttpResponse
    {
        $span = $this->child($this->step, 'embeddings', $model, [
            'gen_ai.provider.name' => 'openrouter',
            'gen_ai.request.model' => $model,
        ]);
        try {
            $response = $request();
            $body = $response->json();
            $span->setData([
                'gen_ai.response.model' => $body['model'],
                'gen_ai.usage.input_tokens' => $body['usage']['prompt_tokens'],
            ]);
            return $response;
        } catch (Throwable $error) {
            $span->setStatus(SpanStatus::internalError())->setData(['error.type' => $error::class]);
            throw $error;
        } finally {
            $span->finish();
        }
    }

    // sentry-manual: database
    public function search(Closure $query): string
    {
        $span = $this->step->startChild(SpanContext::make()->setOp('db')
            ->setDescription('Find nearest note')->setData(['db.system.name' => 'postgresql']));
        try {
            return $query();
        } catch (PDOException $error) {
            $span->setStatus(SpanStatus::unavailable());
            throw $error;
        } finally {
            $span->finish();
        }
    }
}
