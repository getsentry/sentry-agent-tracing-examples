<?php

/** Starts the app, plays one scenario over HTTP, and stops the app. */

require __DIR__.'/vendor/autoload.php';

use Illuminate\Http\Client\Factory as Http;
use Symfony\Component\Process\Process;

// scenario -> the (chat, message) pairs to send, in order, the customer's token, and the HTTP status expected back
$scenarios = [
    'two-turns' => [[['a', 'Find me a hoodie.'], ['a', 'How much is it?'], ['b', 'Where is my order 1042?']], 'token-retail', 200],
    'tool-failure' => [[['a', 'What did I buy in order 1029? Please refund it too.']], 'token-retail', 200],
    'provider-error' => [[['a', 'Find me a hoodie.']], 'token-retail', 500],
    // A zero-retention customer, whose message the provider's error quotes back.
    'provider-error-zdr' => [[['a', 'My email is jane.doe@example.com. Find me a hoodie.']], 'token-health', 500],
    'zdr-tenant' => [[['a', 'My email is jane.doe@example.com. Find me a hoodie.']], 'token-health', 200],
    'regular-tenant' => [[['a', 'Find me a hoodie.']], 'token-retail', 200],
];
[$turns, $token, $status] = $scenarios[$argv[1] ?? ''] ?? exit('Pick a scenario: '.implode(', ', array_keys($scenarios)).PHP_EOL);

// A new database for each run.
$database = tempnam(sys_get_temp_dir(), 'store');
(new Process([PHP_BINARY, 'artisan', 'migrate', '--force'], __DIR__, ['DB_DATABASE' => $database, 'SENTRY_DSN' => '']))->mustRun();

$socket = stream_socket_server('tcp://127.0.0.1:0');
$address = stream_socket_get_name($socket, false);
fclose($socket);
// LOG_STACK as in .env.example, which this run does not read.
$app = new Process([PHP_BINARY, '-S', $address, '-t', 'public'], __DIR__, ['DB_DATABASE' => $database, 'LOG_STACK' => 'single,sentry_logs']);
$app->start(fn ($type, $output) => print $output);

try {
    $http = (new Http)->baseUrl("http://{$address}")->timeout(90)->acceptJson()->withToken($token);
    retry(120, fn () => $http->get('/up')->throw(), 250);

    $chats = [];
    foreach ($turns as [$chat, $message]) {
        $chats[$chat] ??= $http->post('/chats')->throw()->json('chat_id');
        $response = $http->post("/chats/{$chats[$chat]}/messages", ['message' => $message]);
        echo "> {$message}\n{$response->status()} ".substr($response->body(), 0, 500).PHP_EOL;
        if ($response->status() !== $status || ($status === 200 && ! $response->json('reply'))) {
            throw new RuntimeException("Expected HTTP {$status}, with a reply if it is 200.");
        }
        // Answering this needs the earlier message of the chat.
        if ($message === 'How much is it?' && ! str_contains($response->json('reply'), '$50')) {
            throw new RuntimeException('Expected the price of the hoodie.');
        }
        if ($evidence = getenv('CHECKER_EVIDENCE_FILE')) {
            $record = match (true) {
                $status === 500 => ['kind' => 'error'],
                $argv[1] === 'zdr-tenant' => ['kind' => 'private'],
                default => [
                    'kind' => 'turn',
                    'prompt' => hash('sha256', $message),
                    'reply' => hash('sha256', $response->json('reply')),
                    'id' => (string) $chats[$chat],
                ],
            };
            file_put_contents($evidence, json_encode($record).PHP_EOL, FILE_APPEND);
        }
    }
} finally {
    $app->stop();
    unlink($database);
}
