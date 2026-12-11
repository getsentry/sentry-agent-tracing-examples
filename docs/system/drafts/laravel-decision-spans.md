# Draft upstream issue: Classification spans use a deprecated name

**Target repo:** `getsentry/sentry-laravel`
**Status:** draft (do not file without repo owner approval)

## Summary

`ClassificationIntegration` (sentry-laravel 4.31.0) gives a `laravel/ai` `Classification` a span with op `gen_ai.evaluate` and `gen_ai.operation.name = evaluate`. sentry-conventions deprecated that name in favor of `gen_ai.decide`, which the JavaScript and Python SDKs send.

It also finds out that a classification failed from the HTTP response, because `laravel/ai` had no event for it. laravel/ai 1.6.0 has one, `ClassificationFailed`. With it, the span would also end when the failure is not an HTTP error, such as a reply that cannot be parsed.

## Expected behavior

Op `gen_ai.decide`, `gen_ai.operation.name = decide`, and a listener for `ClassificationFailed`.
