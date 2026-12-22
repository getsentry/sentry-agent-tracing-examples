<?php

use Illuminate\Foundation\Application;
use Illuminate\Foundation\Configuration\Exceptions;
use Illuminate\Queue\Events\JobProcessing;
use Illuminate\Support\Facades\Queue;
use Sentry\Laravel\Integration;

$app = Application::configure(basePath: dirname(__DIR__))
    ->withExceptions(function (Exceptions $exceptions): void {
        Integration::handles($exceptions);
    })
    ->create();

$app->booted(function () {
    Queue::before(function (JobProcessing $event) {
        Integration::setConversationId($event->job->uuid()); // sentry-manual: conversation-id
    });
});

return $app;
