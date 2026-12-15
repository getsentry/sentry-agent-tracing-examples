# Use gen_ai.decide for Laravel AI classifications

> **Fix** · [getsentry/sentry-laravel](https://github.com/getsentry/sentry-laravel).
> Small SDK change. Check the guard that prevents duplicate chat spans too.

---

All four classification spans we captured used `gen_ai.evaluate`, including the provider failure. A query for `gen_ai.decide` misses them.

Update the op, `gen_ai.operation.name` and description to [the current decision convention](https://github.com/getsentry/sentry-conventions/pull/696). Update the [chat suppression check](https://github.com/getsentry/sentry-laravel/blob/4.31.0/src/Sentry/Laravel/Features/AiIntegration.php#L269-L273) at the same time so each decision is counted once.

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

Use PHP 8.4, `sentry/sentry-laravel` 4.31.0, `sentry/sentry` 4.40.0 and `laravel/ai` 1.6.0. Set `traces_sample_rate` to `1.0` and clear cached configuration before starting the app. Configure OpenRouter with a dummy key. The HTTP response is faked.

```php
// config/sentry.php: 'traces_sample_rate' => 1.0
// routes/web.php
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Http;
use Laravel\Ai\Classification;
use Laravel\Ai\Classification\Boolean;

Route::get('/triage', function (Request $r) {
    Http::fake(['*' => Http::response(['error' => ['message' => 'Unavailable', 'code' => 500]], 500)]);
    return [
        'for_support' => Classification::of(['email' => $r->input('email')])
            ->question('for_support', new Boolean('Is this a support request?'))
            ->classify('openrouter')['for_support']->isTrue(),
    ];
});
```

Request `/triage?email=Where+is+my+refund`. The app returns HTTP 500. Inspect the failed decision span. [The integration](https://github.com/getsentry/sentry-laravel/blob/4.31.0/src/Sentry/Laravel/Features/ClassificationIntegration.php#L73-L88) emits `gen_ai.evaluate`, `evaluate` and `evaluate <model>`. Expect `gen_ai.decide`, `decide` and `decide <model>`.

</details>
