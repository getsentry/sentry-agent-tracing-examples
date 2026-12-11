<?php

namespace App\Ai;

use Laravel\Ai\Classification;
use Laravel\Ai\Classification\Boolean;
use Laravel\Ai\Classification\Choice;
use Laravel\Ai\Classification\Score;

/** The decisions: is this email for us, which team answers it, and is the reply good enough. */
class Triage
{
    /** OpenRouter's privacy setting: only use providers that don't keep what we send. */
    private const PRIVACY = ['provider' => ['data_collection' => 'deny']];

    /** The team that should answer, or null when the email is not for a store's support team. */
    public static function chooseDepartment(string $email): ?string
    {
        $answers = Classification::of(['email' => $email])
            ->question('for_support', new Boolean(
                'Is a customer of an online clothing store asking for help with an order, a payment, or the website?',
            ))
            ->question('department', new Choice('Which team should answer?', [
                'billing' => 'Charges, refunds and invoices',
                'technical' => 'Problems using the website or an account',
            ]))
            ->withProviderOptions(self::PRIVACY)
            ->classify();

        return $answers['for_support']->isTrue() ? $answers['department']->choice : null;
    }

    /** How well the reply answers the email, from 0 (not at all) to 2 (fully). */
    public static function judgeReply(string $email, string $reply): float
    {
        return Classification::of(['email' => $email, 'reply' => $reply])
            ->question('helpful', new Score('Does the reply address what the customer asked for?', [
                'Ignores the request', 'Addresses part of it', 'Addresses all of it',
            ]))
            ->withProviderOptions(self::PRIVACY)
            ->classify()['helpful']->score;
    }
}
