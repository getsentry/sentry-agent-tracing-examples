<?php

namespace App\Ai\Tools;

use Illuminate\Contracts\JsonSchema\JsonSchema;
use Laravel\Ai\Contracts\Tool;
use Laravel\Ai\Tools\Request;
use RuntimeException;

/** Always fails: the sample store has no payment service. */
class RefundOrder implements Tool
{
    public function description(): string
    {
        return 'Refund an order to the customer.';
    }

    public function schema(JsonSchema $schema): array
    {
        return ['order_id' => $schema->string()->required()];
    }

    public function handle(Request $request): string
    {
        throw new RuntimeException('The payment service is not available.');
    }
}
