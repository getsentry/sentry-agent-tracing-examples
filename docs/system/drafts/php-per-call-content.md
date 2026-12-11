# PHP apps can't turn AI prompt and reply recording on or off per request

**Target repo:** `getsentry/sentry-php`, for use by `getsentry/sentry-laravel`
**Status:** draft (do not file without repo owner approval)
**Versions:** sentry/sentry 4.40.0 and 5.0.0, sentry-laravel 4.31.0, laravel/ai 1.6.0; checked 2026-12-11

## Problem
Some apps must record prompts and replies for most customers but never for those with a zero-retention contract. In PHP, `data_collection.gen_ai.inputs` and `.outputs` accept only booleans, set once in config. The JavaScript SDK's AI integrations accept a function for `recordInputs`/`recordOutputs` that decides per call (11.15.0, for example [sentry-javascript#26468](https://github.com/getsentry/sentry-javascript/pull/26468)). A PHP app has to strip content after the fact, which is easy to get wrong. No existing issue or PR found; sentry-php 5.0.0 still takes booleans.

## Steps to reproduce
```php
// config/sentry.php
'traces_sample_rate' => 1.0,
'data_collection' => ['gen_ai' => ['inputs' => true, 'outputs' => true]],
// There is no way to say "not for this request" here.
```
A `laravel/ai` agent call for a zero-retention customer then records `gen_ai.input.messages` and `gen_ai.output.messages` like any other.
Example: https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/chat/laravel-ai

## Expected
`data_collection.gen_ai.inputs` and `.outputs` also accept a callable, called for each AI span (or each AI call) with enough context to decide, returning a boolean. Content left out is never put on the span, the error event or the logs.

## Actual
Only booleans. The resolver rejects anything else.

## Cause
`DataCollectionOptions` allows only `bool` for `gen_ai.inputs` and `gen_ai.outputs` ([DataCollectionOptions.php#L244-L246](https://github.com/getsentry/sentry-php/blob/4.40.0/src/DataCollection/DataCollectionOptions.php#L244-L246), same in 5.0.0), and sentry-laravel reads them per span through `Feature::shouldCollectGenAi()` ([Feature.php#L138-L148](https://github.com/getsentry/sentry-laravel/blob/4.31.0/src/Sentry/Laravel/Features/Feature.php#L138-L148)).

## Workaround
A callback set as both `before_send_transaction` and `before_send` that knows the current customer and blanks the content attributes:
```php
foreach ($event->getSpans() as $span) {
    $span->setData(['gen_ai.input.messages' => null, 'gen_ai.output.messages' => null,
        'gen_ai.system_instructions' => null, 'gen_ai.tool.call.arguments' => null, 'gen_ai.tool.call.result' => null]);
}
```
Limits: `before_send` is needed because an error event copies the data of the active span into `contexts.trace.data` ([Span::getTraceContext()](https://github.com/getsentry/sentry-php/blob/4.40.0/src/Tracing/Span.php#L454)). The app must list every content attribute, so one a later SDK version adds leaks until the list is updated. `Span::setData()` merges and there is no way to remove a key, so the keys stay with value null. Untested alternative: change the shared client options per request (`getOptions()->getDataCollection()->setGenAi([...])`), which affects everything else in the process until reset.

## Who it affects
PHP and Laravel apps with tenants or customers under different data-retention terms, on every request for the restricted ones.
