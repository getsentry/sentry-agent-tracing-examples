<?php

return [
    'default' => 'openrouter',
    'default_for_classification' => 'typesafe',

    'providers' => [
        'openrouter' => [
            'driver' => 'openrouter',
            'key' => env('OPENROUTER_API_KEY'),
            'url' => env('MODEL_BASE_URL', 'https://openrouter.ai/api/v1'),
            'models' => ['text' => ['default' => env('OPENROUTER_MODEL', 'anthropic/claude-haiku-5.5')]],
        ],

        // TypeSafe's decision model, through OpenRouter.
        'typesafe' => [
            'driver' => 'typesafe',
            'key' => env('OPENROUTER_API_KEY'),
            'url' => env('MODEL_BASE_URL', 'https://openrouter.ai/api/v1'),
            'models' => ['classification' => ['default' => env('DECISION_MODEL', 'typesafe/jev-1.13')]],
        ],
    ],
];
