<?php

namespace App\Ai\Agents;

use App\Ai\Tools\GetOrder;
use App\Ai\Tools\RefundOrder;
use App\Ai\Tools\SearchProducts;
use App\Models\Customer;
use Laravel\Ai\Concerns\RemembersConversations;
use Laravel\Ai\Contracts\Agent;
use Laravel\Ai\Contracts\Conversational;
use Laravel\Ai\Contracts\HasProviderOptions;
use Laravel\Ai\Contracts\HasTools;
use Laravel\Ai\Enums\Lab;
use Laravel\Ai\Promptable;

class SupportAssistant implements Agent, Conversational, HasProviderOptions, HasTools
{
    use Promptable, RemembersConversations;

    public function __construct(private Customer $customer) {}

    public function instructions(): string
    {
        return 'You are the support assistant of the Acme Store. Use the tools to look up products and orders, '
            .'and to refund orders. Never guess. Answer in one or two sentences.';
    }

    public function tools(): array
    {
        return [new SearchProducts, new GetOrder, new RefundOrder];
    }

    /** OpenRouter's privacy settings: only use providers that don't keep what we send. */
    public function providerOptions(Lab|string $provider): array
    {
        $options = ['data_collection' => 'deny'];

        return ['provider' => $this->customer->zero_retention ? [...$options, 'zdr' => true] : $options];
    }
}
