<?php

return [
    'default' => 'openrouter',

    'providers' => [
        'openrouter' => [
            'driver' => 'openrouter',
            'key' => env('OPENROUTER_API_KEY'),
            'url' => env('MODEL_BASE_URL', 'https://openrouter.ai/api/v1'),
            'models' => ['text' => ['default' => env('OPENROUTER_MODEL', 'anthropic/claude-haiku-5.5')]],
        ],
    ],
];
