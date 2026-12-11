<?php

namespace App\Ai\Tools;

use Illuminate\Contracts\JsonSchema\JsonSchema;
use Illuminate\Support\Facades\DB;
use Laravel\Ai\Contracts\Tool;
use Laravel\Ai\Tools\Request;

class GetOrder implements Tool
{
    public function description(): string
    {
        return 'Look up an order by its number.';
    }

    public function schema(JsonSchema $schema): array
    {
        return ['order_id' => $schema->string()->required()];
    }

    public function handle(Request $request): string
    {
        $order = DB::table('orders')->find($request['order_id']);

        return $order ? json_encode($order) : "There is no order {$request['order_id']}.";
    }
}
