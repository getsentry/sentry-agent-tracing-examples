<?php

namespace App;

use Sentry\Event; // sentry-manual: per-customer-opt-out
use Sentry\Logs\Log; // sentry-manual: per-customer-opt-out

/** Keeps the chats of customers with a zero-retention contract out of Sentry. */
class ZeroRetention
{
    private const CONTENT = [
        'gen_ai.input.messages' => null,
        'gen_ai.output.messages' => null,
        'gen_ai.system_instructions' => null,
        'gen_ai.tool.call.arguments' => null,
        'gen_ai.tool.call.result' => null,
    ];

    // sentry-manual: per-customer-opt-out
    public static function stripContent(Event $event): Event
    {
        if (request()->user()?->zero_retention) {
            foreach ($event->getSpans() as $span) {
                $span->setData(array_intersect_key(self::CONTENT, $span->getData()));
            }
            // An error carries a copy of the data of the span it happened in.
            $trace = $event->getContexts()['trace'] ?? [];
            $event->setContext('trace', [...$trace, 'data' => array_diff_key($trace['data'] ?? [], self::CONTENT)]);
            // Its message, and the log lines before it, can quote a model provider's reply.
            foreach ($event->getExceptions() as $exception) {
                $exception->setValue('[removed]');
            }
            $event->setBreadcrumb([]);
        }

        return $event;
    }

    // sentry-manual: per-customer-opt-out
    public static function stripLog(Log $log): Log
    {
        // Laravel logs every error, with the same message the error has.
        if (request()->user()?->zero_retention) {
            $log->setBody('[removed]');
        }

        return $log;
    }
}
