# `laravel/ai` classifications get the deprecated `gen_ai.evaluate` span, and some failed ones are lost

**Target repo:** `getsentry/sentry-laravel`
**Status:** draft (do not file without repo owner approval)
**Versions:** sentry-laravel 4.31.0 (same code on `master` and in 5.0.0-beta1), sentry/sentry 4.40.0, laravel/ai 1.6.0; checked 2026-12-11

## Problem
A `laravel/ai` `Classification` gets a span with op `gen_ai.evaluate`. sentry-conventions deprecated that op in favor of `gen_ai.decide` ([sentry-conventions#696](https://github.com/getsentry/sentry-conventions/pull/696)), which the JavaScript and Python SDKs use, so Laravel decisions don't line up with theirs in Sentry. Separately, a classification that fails without an HTTP error never ends its span, so the failure is missing from the trace. laravel/ai 1.6.0 now has a `ClassificationFailed` event that would cover it. No existing issue or PR found.

## Steps to reproduce
```php
// config/sentry.php: 'traces_sample_rate' => 1.0
use Laravel\Ai\Classification;
use Laravel\Ai\Classification\Boolean;

Route::post('/triage', fn (Request $r) => [
    'for_support' => Classification::of(['email' => $r->input('email')])
        ->question('for_support', new Boolean('Is this a support request?'))
        ->classify()['for_support']->isTrue(),
]);
```
Call the route and open the transaction in Sentry.
Example: https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/classifier/laravel-ai-classify

## Expected
A span with op `gen_ai.decide`, `gen_ai.operation.name: "decide"` and description `decide <model>`. When the classification throws for any reason, the span ends with an error status.

## Actual
Op `gen_ai.evaluate`, `gen_ai.operation.name: "evaluate"`, description `evaluate <model>`. When the classification throws before or without an HTTP error response (for example the `InvalidArgumentException` the OpenRouter classification gateway throws for an unsupported attachment), the span never ends. sentry-php drops unfinished spans when the transaction is sent, and the request's current span stays set to the lost span.

## Cause
- The op and operation name are hard-coded in `handleClassifyingForTracing` ([ClassificationIntegration.php#L74-L88](https://github.com/getsentry/sentry-laravel/blob/4.31.0/src/Sentry/Laravel/Features/ClassificationIntegration.php#L74-L88)).
- Failures are found only from `ResponseReceived` with status 400 or more, `ConnectionFailed` and `ProviderFailedOver` ([#L54-L59](https://github.com/getsentry/sentry-laravel/blob/4.31.0/src/Sentry/Laravel/Features/ClassificationIntegration.php#L54-L59)); the comment there says laravel/ai has no failure event. laravel/ai 1.6.0 dispatches `Laravel\Ai\Events\ClassificationFailed` (with `invocationId` and `exception`) for every failed attempt, from `Classifies::classify()`.
- sentry-php's `Transaction::finish()` only sends spans with an end timestamp.

## Workaround
None in config. Renaming the op in `before_send_transaction` is possible but changes data the SDK owns.

## Who it affects
Every Laravel app that uses `laravel/ai` classification with tracing on: every decision has the old op. The lost span affects only failures that are not HTTP errors.
