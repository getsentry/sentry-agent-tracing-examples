<?php

namespace App\Ai;

use Illuminate\Contracts\JsonSchema\JsonSchema;
use Laravel\Ai\Contracts\Tool;
use Laravel\Ai\Tools\Request;
use RuntimeException;

class CheckStock implements Tool
{
    public function description(): string
    {
        return 'Look up the number of units available for a SKU in the warehouse.';
    }

    public function schema(JsonSchema $schema): array
    {
        return ['sku' => $schema->string()->required()];
    }

    public function handle(Request $request): string
    {
        return match ($request['sku']) {
            'CUP' => '42 units',
            'MUG' => '7 units',
            default => throw new RuntimeException('Unknown SKU'),
        };
    }
}
