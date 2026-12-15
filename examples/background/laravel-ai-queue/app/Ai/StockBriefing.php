<?php

namespace App\Ai;

use Laravel\Ai\Attributes\MaxSteps;
use Laravel\Ai\Contracts\Agent;
use Laravel\Ai\Contracts\HasProviderOptions;
use Laravel\Ai\Contracts\HasTools;
use Laravel\Ai\Enums\Lab;
use Laravel\Ai\Promptable;

#[MaxSteps(3)]
class StockBriefing implements Agent, HasProviderOptions, HasTools
{
    use Promptable;

    public function instructions(): string
    {
        return 'Write a one-line stock report for the shift lead. Call CheckStock once per SKU, in the order requested. '
            .'Include the quantity as digits and recommend whether to restock below 10 units. '
            .'If the lookup fails, report UNAVAILABLE and stop without retrying.';
    }

    public function tools(): array
    {
        return [new CheckStock];
    }

    public function providerOptions(Lab|string $provider): array
    {
        return ['provider' => ['data_collection' => 'deny']];
    }
}
