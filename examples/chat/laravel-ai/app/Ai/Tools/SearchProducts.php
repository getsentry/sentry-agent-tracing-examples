<?php

namespace App\Ai\Tools;

use Illuminate\Contracts\JsonSchema\JsonSchema;
use Illuminate\Support\Facades\DB;
use Laravel\Ai\Contracts\Tool;
use Laravel\Ai\Tools\Request;

class SearchProducts implements Tool
{
    public function description(): string
    {
        return 'Find products by a word in their name, such as "hoodie".';
    }

    public function schema(JsonSchema $schema): array
    {
        return ['query' => $schema->string()->required()];
    }

    public function handle(Request $request): string
    {
        $products = DB::table('products')->whereLike('name', "%{$request['query']}%")->get();

        return $products->toJson();
    }
}
