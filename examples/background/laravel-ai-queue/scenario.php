<?php

use App\Ai\StockBriefing;
use Illuminate\Contracts\Console\Kernel;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Laravel\Ai\Responses\AgentResponse;
use Symfony\Component\Process\Process;

require __DIR__.'/vendor/autoload.php';

$scenario = $argv[1] ?? '';
$expected = match ($scenario) {
    'run' => ['CUP' => '42', 'MUG' => '7'],
    'production' => ['CUP' => '42'],
    'tool-failure' => ['BOWL' => 'UNAVAILABLE'],
};

// Dispatch and drain only the jobs in this temporary database.
$database = tempnam(sys_get_temp_dir(), 'stock-');
$env = [
    'APP_ENV' => $scenario === 'production' ? 'production' : 'local',
    'APP_KEY' => 'base64:'.base64_encode(random_bytes(32)),
    'DB_CONNECTION' => 'sqlite',
    'DB_DATABASE' => $database,
    'DB_URL' => '',
    'DB_QUEUE_CONNECTION' => 'sqlite',
    'QUEUE_CONNECTION' => 'database',
    'QUEUE_FAILED_DRIVER' => 'null',
    'CACHE_STORE' => 'array',
];
foreach ($env as $key => $value) {
    $_SERVER[$key] = $_ENV[$key] = $value;
}

try {
    // The producer is a fixture. Only the worker owns a trace, one per job.
    $_ENV['SENTRY_TRACE_QUEUE_ENABLED'] = 'false'; // sentry-manual: job-traces
    $_ENV['SENTRY_TRACE_QUEUE_JOBS_ENABLED'] = 'false'; // sentry-manual: job-traces
    $app = require __DIR__.'/bootstrap/app.php';
    $app->make(Kernel::class)->bootstrap();
    Schema::create('jobs', function (Blueprint $table) {
        $table->id();
        $table->string('queue')->index();
        $table->longText('payload');
        $table->unsignedTinyInteger('attempts');
        $table->unsignedInteger('reserved_at')->nullable();
        $table->unsignedInteger('available_at');
        $table->unsignedInteger('created_at');
    });
    Schema::create('reports', function (Blueprint $table) {
        $table->string('sku')->primary();
        $table->text('report');
    });

    foreach (array_keys($expected) as $sku) {
        $request = $scenario === 'tool-failure'
            ? 'Check SKU MUG first, then check SKU BOWL as a substitute.'
            : "Check SKU $sku.";
        StockBriefing::make()->queue("For night-shift@example.com: $request")
            ->then(static function (AgentResponse $response) use ($sku) {
                DB::table('reports')->insert(['sku' => $sku, 'report' => $response->text]);
            });
    }

    if (DB::table('jobs')->count() !== count($expected)) {
        throw new RuntimeException('Stock briefings were not queued.');
    }
    unset($_ENV['SENTRY_TRACE_QUEUE_ENABLED'], $_ENV['SENTRY_TRACE_QUEUE_JOBS_ENABLED']); // sentry-manual: job-traces
    $worker = new Process([
        PHP_BINARY, 'artisan', 'queue:work', 'database', '--stop-when-empty', '--sleep=0', '--tries=1',
    ], __DIR__, $env);
    $worker->setTimeout(180)->mustRun(fn ($type, $line) => print $line);

    foreach ($expected as $sku => $value) {
        $report = DB::table('reports')->where('sku', $sku)->value('report');
        if (!$report || !preg_match("/\\b$value\\b/i", $report)) {
            throw new RuntimeException("Missing or incorrect stock report for $sku.");
        }
        echo $report.PHP_EOL;
        if ($evidence = getenv('CHECKER_EVIDENCE_FILE')) {
            $record = $scenario === 'production' ? ['kind' => 'private'] : ['kind' => 'task', 'agents' => ['StockBriefing']];
            file_put_contents($evidence, json_encode($record).PHP_EOL, FILE_APPEND);
        }
    }
} finally {
    unlink($database);
}
