<?php

namespace App\Ai\Agents;

use Laravel\Ai\Contracts\Agent;
use Laravel\Ai\Contracts\HasProviderOptions;
use Laravel\Ai\Enums\Lab;
use Laravel\Ai\Promptable;

class TechnicalAgent implements Agent, HasProviderOptions
{
    use Promptable;

    public function instructions(): string
    {
        return 'You answer website and account problems for the Acme Store. Reply in two sentences.';
    }

    /** OpenRouter's privacy setting: only use providers that don't keep what we send. */
    public function providerOptions(Lab|string $provider): array
    {
        return ['provider' => ['data_collection' => 'deny']];
    }
}
