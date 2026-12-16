<?php

use Illuminate\Contracts\Console\Kernel;
use Illuminate\Support\Facades\Http;
use Laravel\Ai\Classification;
use Laravel\Ai\Classification\Boolean;
use Laravel\Ai\Files\Image;
use Sentry\SentrySdk;
use Sentry\Tracing\TransactionContext;

require getcwd().'/vendor/autoload.php';
$app = require getcwd().'/bootstrap/app.php';
$app->make(Kernel::class)->bootstrap();
Http::preventStrayRequests();

$hub = SentrySdk::getCurrentHub();
$transaction = $hub->startTransaction(TransactionContext::make()->setName('invalid-photo')->setOp('cli'));
$hub->setSpan($transaction);
$photo = Image::fromBase64('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'image/gif');

try {
    Classification::of(['email' => 'Is the shirt damaged?'], ['photo' => $photo])
        ->question('damaged', new Boolean('Does the photo show a damaged item?'))
        ->classify('openrouter');
    throw new RuntimeException('Expected an unsupported GIF to fail before HTTP.');
} catch (InvalidArgumentException $error) {
    if (! str_contains($error->getMessage(), 'image/gif')) {
        throw $error;
    }
} finally {
    $transaction->finish();
}
