# Feature request: let PHP apps turn AI prompt and reply recording on or off per request

**Target repo:** `getsentry/sentry-php`, for use by `getsentry/sentry-laravel`
**Status:** draft (do not file without repo owner approval)
**Kind:** feature request
**Versions:** sentry/sentry 4.40.0 and 5.0.0, sentry-laravel 4.31.0, laravel/ai 1.6.0; checked 2026-12-11

## Problem
Some apps must record prompts and replies for most customers but never for those with a zero-retention contract. In PHP, `data_collection.gen_ai.inputs` and `.outputs` accept only booleans, set once in config. The JavaScript SDK's AI integrations accept a function for `recordInputs`/`recordOutputs` that decides per call (11.15.0, for example [sentry-javascript#26468](https://github.com/getsentry/sentry-javascript/pull/26468)). A PHP app can flip the client's options per request with the public `DataCollectionOptions::setGenAi()` ([DataCollectionOptions.php#L175-L188](https://github.com/getsentry/sentry-php/blob/4.40.0/src/DataCollection/DataCollectionOptions.php#L175-L188)), which Laravel reads for each span. But those options belong to the shared client, so under Octane, queue workers or concurrent requests one request's setting leaks into another, and the app must remember to reset it. The other way is to strip the content after the fact from several places, which is easy to get wrong. A request-scoped callback avoids both. No existing issue or PR found.

## Steps to reproduce
```php
// config/sentry.php
'traces_sample_rate' => 1.0,
'enable_logs' => true,
'data_collection' => ['gen_ai' => ['inputs' => true, 'outputs' => true]],
// There is no way to say "not for this request" here.
```
A `laravel/ai` agent call for a zero-retention customer then records `gen_ai.input.messages` and `gen_ai.output.messages` like any other. If the call fails, the error event and Laravel's error log can carry the same text.
Example: https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/chat/laravel-ai

## Expected
`data_collection.gen_ai.inputs` and `.outputs` also accept a callable, called for each AI call with enough context to decide, returning a boolean. Content left out is never recorded by the AI instrumentation: not on its spans, and not in the copy of a span's data that an error event carries. This can only cover what the AI instrumentation records; the app's own logs and exception messages can still quote the same text.

## Actual
Only booleans. The options resolver rejects anything else.

## Cause
`DataCollectionOptions` allows only `bool` for `gen_ai.inputs` and `gen_ai.outputs` ([4.40.0 DataCollectionOptions.php#L244-L246](https://github.com/getsentry/sentry-php/blob/4.40.0/src/DataCollection/DataCollectionOptions.php#L244-L246), same in [5.0.0](https://github.com/getsentry/sentry-php/blob/5.0.0/src/DataCollection/DataCollectionOptions.php#L244-L246)). sentry-laravel reads them per span through `Feature::shouldCollectGenAi()` ([Feature.php#L138-L148](https://github.com/getsentry/sentry-laravel/blob/4.31.0/src/Sentry/Laravel/Features/Feature.php#L138-L148)).

## Workaround
Strip the content in three hooks, for the restricted customers only. Scrubbing spans is not enough: an error event copies the data of the span it happened in into `contexts.trace.data` ([Scope.php#L586-L592](https://github.com/getsentry/sentry-php/blob/4.40.0/src/State/Scope.php#L586-L592)), and the exception message and logs can quote a provider's reply.
```php
// config/sentry.php: 'before_send_transaction' => [ZeroRetention::class, 'stripContent'],
//   'before_send' => [ZeroRetention::class, 'stripContent'], 'before_send_log' => [ZeroRetention::class, 'stripLog'],
class ZeroRetention {
    private const CONTENT = ['gen_ai.input.messages' => null, 'gen_ai.output.messages' => null,
        'gen_ai.system_instructions' => null, 'gen_ai.tool.call.arguments' => null, 'gen_ai.tool.call.result' => null];

    public static function stripContent(Event $event): Event {
        if (request()->user()?->zero_retention) {
            foreach ($event->getSpans() as $span) {
                $span->setData(array_intersect_key(self::CONTENT, $span->getData()));
            }
            $trace = $event->getContexts()['trace'] ?? [];
            $event->setContext('trace', [...$trace, 'data' => array_diff_key($trace['data'] ?? [], self::CONTENT)]);
            foreach ($event->getExceptions() as $exception) { $exception->setValue('[removed]'); }
            $event->setBreadcrumb([]);
        }
        return $event;
    }

    public static function stripLog(Log $log): Log {
        if (request()->user()?->zero_retention) { $log->setBody('[removed]'); }
        return $log;
    }
}
```
Limits: the app must list every content attribute, so one that a later SDK version adds leaks until the list is updated. `Span::setData()` merges, so the keys stay on the span with value `null`. The callback blanks every exception message and log body for these customers, not just AI content. It still leaves log attributes, including the message parameters ([LogsAggregator.php#L105-L145](https://github.com/getsentry/sentry-php/blob/4.40.0/src/Logs/LogsAggregator.php#L105-L145)), and captured HTTP request bodies ([RequestIntegration.php#L134-L140](https://github.com/getsentry/sentry-php/blob/4.40.0/src/Integration/RequestIntegration.php#L134-L140)), so it does not guarantee zero retention on its own.

## Who it affects
PHP and Laravel apps with tenants or customers under different data-retention terms, on every request for the restricted ones.
