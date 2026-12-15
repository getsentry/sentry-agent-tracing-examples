<?php

declare(strict_types=1);

use NeuronAI\Agent\Agent;
use NeuronAI\Agent\Observability\ToolCalled;
use NeuronAI\Chat\Messages\UserMessage;
use NeuronAI\HttpClient\Curl\CurlHttpClient;
use NeuronAI\HttpClient\HttpRequest;
use NeuronAI\HttpClient\HttpResponse;
use NeuronAI\Providers\OpenAILike;
use NeuronAI\RAG\Document;
use NeuronAI\RAG\Embeddings\OpenAILikeEmbeddings;
use NeuronAI\Tools\Tool;
use NeuronAI\Tools\ToolOutput;

require __DIR__.'/vendor/autoload.php';
require __DIR__.'/instrument.php';

const CHAT_MODEL = 'openai/gpt-4o-mini';

// Use the same OpenRouter routing policy for the model and the embedding provider.
final class ShopClient extends CurlHttpClient
{
    public function __construct(private ShopTrace $trace)
    {
        parent::__construct();
    }

    public function request(HttpRequest $request): HttpResponse
    {
        $request->body['provider'] = ['data_collection' => 'deny'];
        if (str_ends_with($request->uri, '/embeddings')) {
            return $this->trace->embed($request->body['model'], fn () => parent::request($request));
        }
        $messages = $request->body['messages'];
        $request->body['tool_choice'] = isset(end($messages)['tool_call_id']) ? 'none' : 'required';
        return parent::request($request);
    }
}

final class LookupArticle extends Tool
{
    protected string $name = 'lookupArticle';
    protected ?string $description = 'Look up the rider’s question in the shop records.';

    public function __construct(
        private string $question,
        private string $databaseUrl,
        private OpenAILikeEmbeddings $embeddings,
        private ShopTrace $trace,
    ) {}

    public function __invoke(): string|ToolOutput
    {
        $query = $this->embeddings->embedText($this->question);
        $articles = $this->embeddings->embedDocuments([
            new Document('Where can I park?'),
            new Document('How long will the shop hold my repaired bike?'),
        ]);
        try {
            return $this->trace->search(fn () => $this->nearestNote($articles, $query));
        } catch (PDOException $error) {
            if (!str_starts_with($error->errorInfo[0] ?? '', '08')) {
                throw $error;
            }
            return ToolOutput::error('Shop records unavailable.');
        }
    }

    private function nearestNote(array $articles, array $query): string
    {
        $url = parse_url($this->databaseUrl);
        $port = $url['port'] ?? 5432;
        $db = new PDO(
            "pgsql:host={$url['host']};port=$port;dbname=".ltrim($url['path'], '/'),
            rawurldecode($url['user'] ?? ''), rawurldecode($url['pass'] ?? ''),
        );
        $db->exec('CREATE TEMP TABLE notes (body text, embedding vector(1536))');
        $insert = $db->prepare('INSERT INTO notes VALUES (?, ?)');
        $bodies = ['There is a rack at the south entrance.', 'Hold for 17 days.'];
        foreach ($articles as $index => $document) {
            $insert->execute([$bodies[$index], json_encode($document->getEmbedding(), JSON_THROW_ON_ERROR)]);
        }
        $nearest = $db->prepare('SELECT body FROM notes ORDER BY embedding <=> ? LIMIT 1');
        $nearest->execute([json_encode($query, JSON_THROW_ON_ERROR)]);
        return $nearest->fetchColumn();
    }
}

$scenario = $argv[1] ?? null;
if (!in_array($scenario, ['answer', 'tool-failure', 'opted-out'], true)) {
    throw new InvalidArgumentException('Choose answer, tool-failure or opted-out.');
}
$trace = new ShopTrace('rider-3329', $scenario === 'opted-out');
$client = new ShopClient($trace);
$url = getenv('MODEL_BASE_URL') ?: 'https://openrouter.ai/api/v1';
$key = getenv('OPENROUTER_API_KEY');
$question = 'How long will the shop hold my repaired bike?';
$database = $scenario === 'tool-failure' ? 'postgresql://127.0.0.1:1/unavailable' : getenv('DATABASE_URL');
$embeddings = new OpenAILikeEmbeddings($url, $key, 'openai/text-embedding-3-small', 1536, $client);
$agent = (new Agent())
    ->setThreadId(bin2hex(random_bytes(16)))
    ->setAiProvider(new OpenAILike($url, $key, CHAT_MODEL, httpClient: $client))
    ->setInstructions('Use the lookup to answer briefly with digits. If it fails, say records are unavailable and do not guess.')
    ->setTools([new LookupArticle($question, $database, $embeddings, $trace)])
    ->toolMaxRuns(1);

$lookup = null;
$agent->subscribe(ToolCalled::class, static function (ToolCalled $event) use (&$lookup) {
    if ($event->tool->hasResult()) {
        $lookup = $event->tool->getResult();
    }
});
$answer = $trace->run($agent, new UserMessage($question));
if ($scenario === 'tool-failure') {
    if (!$lookup instanceof ToolOutput || !$lookup->isError() || !str_contains(strtolower($answer), 'unavailable')) {
        throw new RuntimeException('Expected an outage and an explanation.');
    }
} elseif ($lookup !== 'Hold for 17 days.' || !preg_match('/\b17\b/', $answer)) {
    throw new RuntimeException('The answer must come from the repair note.');
}
echo $answer.PHP_EOL;
$evidence = getenv('CHECKER_EVIDENCE_FILE');
if ($evidence !== false && $evidence !== '') {
    $record = $scenario === 'opted-out' ? ['kind' => 'private'] : [
        'kind' => 'turn',
        'prompt' => hash('sha256', $question),
        'reply' => hash('sha256', $answer),
        'id' => $agent->getThreadId(),
    ];
    file_put_contents($evidence, json_encode($record, JSON_THROW_ON_ERROR)."\n", FILE_APPEND);
}
