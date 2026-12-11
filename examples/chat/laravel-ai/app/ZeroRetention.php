<?php

namespace App;

use Sentry\Event; // sentry-manual: per-customer-opt-out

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
    public static function stripContent(Event $transaction): Event
    {
        if (request()->user()?->zero_retention) {
            foreach ($transaction->getSpans() as $span) {
                $span->setData(array_intersect_key(self::CONTENT, $span->getData()));
            }
        }

        return $transaction;
    }
}
