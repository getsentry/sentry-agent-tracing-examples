# `laravel/ai` classifications get the deprecated `gen_ai.evaluate` span op instead of `gen_ai.decide`

**Target repo:** `getsentry/sentry-laravel`
**Status:** draft (do not file without repo owner approval)
**Kind:** bug
**Versions:** sentry-laravel 4.31.0 (same code on `master` and in 5.0.0-beta1), sentry/sentry 4.40.0, laravel/ai 1.6.0; checked 2026-12-11

## Problem
A `laravel/ai` `Classification` gets a span with op `gen_ai.evaluate`. sentry-conventions deprecated that op in favor of `gen_ai.decide` ([sentry-conventions#696](https://github.com/getsentry/sentry-conventions/pull/696)), which the JavaScript and Python SDKs use, so Laravel decisions don't line up with theirs in Sentry: a query or dashboard for `gen_ai.decide` misses every Laravel decision. No existing issue or PR found.

## Steps to reproduce
```php
// config/sentry.php: 'traces_sample_rate' => 1.0
// routes/web.php
use Illuminate\Http\Request;
use Laravel\Ai\Classification;
use Laravel\Ai\Classification\Boolean;

Route::get('/triage', fn (Request $r) => [
    'for_support' => Classification::of(['email' => $r->input('email')])
        ->question('for_support', new Boolean('Is this a support request?'))
        ->classify()['for_support']->isTrue(),
]);
```
Call the route (`curl 'localhost:8000/triage?email=Where+is+my+refund'`) with a classification provider configured in `config/ai.php`, and open the transaction in Sentry.
Example: https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/classifier/laravel-ai-classify

## Expected
A span with op `gen_ai.decide`, `gen_ai.operation.name: "decide"` and description `decide <model>`.

## Actual
Op `gen_ai.evaluate`, `gen_ai.operation.name: "evaluate"`, description `evaluate <model>`.

## Cause
The op, operation name and description are hard-coded in `handleClassifyingForTracing` ([ClassificationIntegration.php#L73-L88](https://github.com/getsentry/sentry-laravel/blob/4.31.0/src/Sentry/Laravel/Features/ClassificationIntegration.php#L73-L88)). `AiIntegration::handleHttpRequestSending` also checks for the `gen_ai.evaluate` op to keep a classification's HTTP request from starting a chat span ([AiIntegration.php#L269-L273](https://github.com/getsentry/sentry-laravel/blob/4.31.0/src/Sentry/Laravel/Features/AiIntegration.php#L269-L273)), so a fix has to change both.

## Workaround
None in config. Renaming the op in `before_send_transaction` is possible but changes data the SDK owns.

## Who it affects
Every Laravel app that uses `laravel/ai` classification with tracing on: every decision has the old op.
