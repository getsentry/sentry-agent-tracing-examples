<?php

$expected = match ($argv[1] ?? '') {
    'run' => ['P1042' => 'delivered', 'P1093' => 'delayed'],
    'tool-failure' => ['P9999' => 'not found'],
};

foreach ($expected as $parcel => $status) {
    $command = escapeshellarg(PHP_BINARY).' '.escapeshellarg(__DIR__.'/parcel.php').' '.$parcel;
    $lines = [];
    exec($command, $lines, $exit);
    $report = implode(PHP_EOL, $lines);
    if ($exit !== 0 || !str_contains(strtolower($report), $status)) {
        throw new RuntimeException("Incorrect or missing report for $parcel.");
    }
    echo $report.PHP_EOL;
    if ($evidence = getenv('CHECKER_EVIDENCE_FILE')) {
        file_put_contents($evidence, json_encode(['kind' => 'task', 'agents' => ['parcel-auditor']]).PHP_EOL, FILE_APPEND);
    }
}
