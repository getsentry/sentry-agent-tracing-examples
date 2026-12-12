# A `laravel/ai` classification that fails without an HTTP error never ends its span, so the span is never sent

**Target repo:** `getsentry/sentry-laravel`
**Status:** draft (do not file without repo owner approval)
**Kind:** bug
**Versions:** sentry-laravel 4.31.0 (same code on `master` and in 5.0.0-beta1), sentry/sentry 4.40.0, laravel/ai 1.6.0; checked 2026-12-11

## Problem
The classification integration learns that a classification failed only from the provider's HTTP response (status 400 or more), a connection failure, or a provider failover. When a classification throws for any other reason, for example an attachment the provider can't take, its `gen_ai.evaluate` span is started but never ended. sentry-php sends only ended spans, so the failed decision is missing from the trace, and the request's current span stays set to the lost span. laravel/ai 1.6.0 dispatches a `ClassificationFailed` event for every failed attempt, which the integration doesn't listen to. No existing issue or PR found.

## Steps to reproduce
No network call is needed: laravel/ai rejects the GIF before it sends anything.
```php
// config/sentry.php: 'traces_sample_rate' => 1.0
// config/ai.php: an 'openrouter' provider with any key
// routes/web.php
use Laravel\Ai\Classification;
use Laravel\Ai\Classification\Boolean;
use Laravel\Ai\Files\Image;

Route::get('/triage', function () {
    // A 1x1 GIF; the OpenRouter decisions endpoint accepts only JPEG, PNG and WebP.
    $gif = Image::fromBase64('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'image/gif');

    return Classification::of(['email' => 'Is this shirt damaged?'], ['photo' => $gif])
        ->question('damaged', new Boolean('Does the photo show a damaged item?'))
        ->classify('openrouter')['damaged']->isTrue();
});
```
Call `GET /triage`. It fails with HTTP 500 and `InvalidArgumentException: OpenRouter decisions only accept JPEG, PNG, or WebP images; [image/gif] given.` Open the transaction and the error in Sentry.

## Expected
The transaction has a `gen_ai.evaluate` span (later `gen_ai.decide`) with an error status, and the error event points at it.

## Actual
The transaction has no classification span, and the error event is captured while the unended span is still the current span, so it points at a span that is never sent. (Read from the 4.31.0 and 1.6.0 source; not run against a live project.)

## Cause
- [ClassificationIntegration.php#L54-L88](https://github.com/getsentry/sentry-laravel/blob/4.31.0/src/Sentry/Laravel/Features/ClassificationIntegration.php#L54-L88): `onBoot` listens to `Classifying`, `Classified`, `ResponseReceived`, `ConnectionFailed` and `ProviderFailedOver` only; the comment there says "laravel/ai dispatches no event for a failed classification". `handleClassifyingForTracing` starts the span and makes it the current span.
- laravel/ai does dispatch one: `Classifies::classify()` wraps the gateway call and dispatches `Laravel\Ai\Events\ClassificationFailed` (with `invocationId` and `exception`) when it throws ([Classifies.php#L48-L58](https://github.com/laravel/ai/blob/v1.6.0/src/Providers/Concerns/Classifies.php#L48-L58)). The GIF is rejected inside that call, in `OpenRouterClassificationGateway::mapImage()`, after `Classifying` was dispatched.
- sentry-php's `Transaction::finish()` keeps only spans with an end timestamp ([Transaction.php#L185-L190](https://github.com/getsentry/sentry-php/blob/4.40.0/src/Tracing/Transaction.php#L185-L190)).

A fix: listen to `ClassificationFailed` (when the class exists), end the span by `invocationId` with an error status, and restore the parent span.

## Workaround
None in config. Catching the exception in the app does not end the span either.

## Who it affects
Laravel apps that use `laravel/ai` classification with tracing on, whenever a classification fails without an HTTP error: for example an unsupported or unreadable attachment. HTTP errors, connection failures and failovers are handled.
