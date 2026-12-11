<?php

namespace App\Ai\Agents;

use App\Ai\Tools\GetOrder;
use Laravel\Ai\Contracts\Agent;
use Laravel\Ai\Contracts\HasProviderOptions;
use Laravel\Ai\Contracts\HasTools;
use Laravel\Ai\Enums\Lab;
use Laravel\Ai\Promptable;

class BillingAgent implements Agent, HasProviderOptions, HasTools
{
    use Promptable;

    public function instructions(): string
    {
        return 'You answer billing emails for the Acme Store. Look up the order first. Refunds take five days. Reply in two sentences.';
    }

    public function tools(): array
    {
        return [new GetOrder];
    }

    /** OpenRouter's privacy setting: only use providers that don't keep what we send. */
    public function providerOptions(Lab|string $provider): array
    {
        return ['provider' => ['data_collection' => 'deny']];
    }
}
