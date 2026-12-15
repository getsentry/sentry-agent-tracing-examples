<?php

/** Starts the app, plays one scenario through POST /emails, and stops the app. */

require __DIR__.'/vendor/autoload.php';

use Illuminate\Http\Client\Factory as Http;
use Symfony\Component\Process\Process;

const REFUND = 'Hi, I was charged twice for order 1042. Please refund the second charge to the card I paid with. Thanks, Jane';
const RECIPE = 'Hello! Do you have a good recipe for banana bread?';

// scenario -> the email to send, and the HTTP status and department expected back
$scenarios = [
    'route' => [REFUND, 200, 'billing'],
    'out-of-scope' => [RECIPE, 200, null],
    'provider-error' => [REFUND, 500, null],
];
[$email, $status, $department] = $scenarios[$argv[1] ?? ''] ?? exit('Pick a scenario: '.implode(', ', array_keys($scenarios)).PHP_EOL);

$socket = stream_socket_server('tcp://127.0.0.1:0');
$address = stream_socket_get_name($socket, false);
fclose($socket);
// LOG_STACK as in .env.example, which this run does not read.
$app = new Process([PHP_BINARY, '-S', $address, '-t', 'public'], __DIR__, ['LOG_STACK' => 'single,sentry_logs']);
$app->start(fn ($type, $output) => print $output);

try {
    $http = (new Http)->baseUrl("http://{$address}")->timeout(90)->acceptJson();
    retry(120, fn () => $http->get('/up')->throw(), 250);

    $ticket = 'ticket-'.bin2hex(random_bytes(4));
    $response = $http->post('/emails', ['ticket_id' => $ticket, 'body' => $email]);
    echo "{$ticket}: {$response->status()} ".substr($response->body(), 0, 500).PHP_EOL;
    if ($response->status() !== $status || $response->json('department') !== $department) {
        throw new RuntimeException("Expected HTTP {$status} and department ".json_encode($department).'.');
    }
    if ($status === 200 && (! $response->json('reply') || is_numeric($response->json('score')) !== ($department !== null))) {
        throw new RuntimeException("Expected a reply, with a score if an agent wrote it.");
    }
    if ($evidence = getenv('CHECKER_EVIDENCE_FILE')) {
        $record = $status === 200 ? ['kind' => 'decision', 'choice' => $response->json('department'), 'id' => $ticket] : ['kind' => 'error'];
        file_put_contents($evidence, json_encode($record).PHP_EOL, FILE_APPEND);
    }
} finally {
    $app->stop();
}
