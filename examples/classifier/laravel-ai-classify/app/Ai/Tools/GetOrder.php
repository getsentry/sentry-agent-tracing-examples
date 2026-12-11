<?php

namespace App\Ai\Tools;

use Illuminate\Contracts\JsonSchema\JsonSchema;
use Laravel\Ai\Contracts\Tool;
use Laravel\Ai\Tools\Request;

class GetOrder implements Tool
{
    private const ORDERS = [
        '1042' => ['item' => 'Acme Mug', 'charges' => ['$18.00 on Dec 1', '$18.00 on Dec 1']],
    ];

    public function description(): string
    {
        return "Look up an order's item and charges by its number.";
    }

    public function schema(JsonSchema $schema): array
    {
        return ['order_id' => $schema->string()->required()];
    }

    public function handle(Request $request): string
    {
        return json_encode(self::ORDERS[$request['order_id']] ?? 'There is no such order.');
    }
}
