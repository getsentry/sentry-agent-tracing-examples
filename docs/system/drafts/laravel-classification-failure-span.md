# Laravel drops the classification span when validation fails before HTTP

> **Filed** · [getsentry/sentry-laravel#1314](https://github.com/getsentry/sentry-laravel/issues/1314) · [Proposed fix in sentry-laravel#1315](https://github.com/getsentry/sentry-laravel/pull/1315)

---

An unsupported GIF triggers `ClassificationFailed` before any provider request. The classification span stays open and is missing from the transaction. A provider HTTP 500 produces a completed error span.

Handle [ClassificationFailed](https://github.com/laravel/ai/blob/v1.6.0/src/Providers/Concerns/Classifies.php#L48-L58) by invocation ID and finish the span with error status exactly once. Restore its parent.

<details>
<summary>Reproduce locally</summary>

Start [Sentry Local](https://cli.sentry.dev/commands/local/) in one terminal. Use a free port.

```sh
sentry local serve --host 127.0.0.1 --port 8969 --format json --attributes
```

In a second terminal, use a local DSN so the SDK sends only to this receiver.

```sh
unset SENTRY_SPOTLIGHT
export SENTRY_DSN=http://public@127.0.0.1:8969/1
export SENTRY_LARAVEL_DSN="$SENTRY_DSN"
```

Use PHP 8.4, `sentry/sentry-laravel` 4.31.0, `sentry/sentry` 4.40.0 and `laravel/ai` 1.6.0. Set `traces_sample_rate` to `1.0` and clear cached configuration before starting the app. Use a dummy OpenRouter key. The image fails validation locally.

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

Request `/triage`. The app returns HTTP 500 with `InvalidArgumentException`. The transaction has no classification span. The exception links to a valid `middleware.handle` span.

[The listener list](https://github.com/getsentry/sentry-laravel/blob/4.31.0/src/Sentry/Laravel/Features/ClassificationIntegration.php#L54-L88) handles HTTP failures. Its comment says Laravel AI dispatches no failure event, but version 1.6.0 dispatches `ClassificationFailed` for this input.

</details>
