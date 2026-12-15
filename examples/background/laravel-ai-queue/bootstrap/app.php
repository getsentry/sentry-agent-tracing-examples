<?php

use Illuminate\Foundation\Application;
use Illuminate\Foundation\Configuration\Exceptions;
use Illuminate\Queue\Events\JobProcessing;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\Facades\Queue;
use Laravel\Ai\Events\ToolFailed;
use Sentry\Laravel\Integration;
use Sentry\SentrySdk;
use Sentry\Tracing\SpanStatus;

$app = Application::configure(basePath: dirname(__DIR__))
    ->withExceptions(function (Exceptions $exceptions): void {
        Integration::handles($exceptions);
    })
    ->create();

$app->booted(function () {
    Queue::before(function (JobProcessing $event) {
        Integration::setConversationId($event->job->uuid()); // sentry-manual: conversation-id
    });

    // sentry-manual: failed-tool
    Event::listen(ToolFailed::class, function (ToolFailed $event) {
        $hub = SentrySdk::getCurrentHub();
        $tool = $hub->getSpan();
        if ($tool?->getOp() !== 'gen_ai.execute_tool') {
            return;
        }
        $tool->setData(['error.type' => $event->exception::class]);
        $tool->setStatus(SpanStatus::internalError());
        $tool->finish();
        // Resume the agent so the next model call is a sibling of the failed tool.
        foreach ($tool->getSpanRecorder()?->getSpans() ?? [] as $span) {
            if ($span->getSpanId() == $tool->getParentSpanId()) {
                $hub->setSpan($span);
                break;
            }
        }
    });
});

return $app;
