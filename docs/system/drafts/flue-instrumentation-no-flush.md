# Draft upstream issue: `createFlueInstrumentation()` loses every span of a `flue run`

**Target repo:** `getsentry/sentry-javascript`
**Status:** draft (do not file without repo owner approval)
**Found in:** `examples/background/js-flue` (`@sentry/node` 11.24.0, `@flue/runtime` and `@flue/cli` 2.3.1)

## Summary

`flue run` is how a Flue agent runs as a CI job or a cron task: it submits one message, prints the reply and ends with `process.exit()`. It disposes the registered instrumentations first, so an instrumentation can flush there. The instrumentation `Sentry.createFlueInstrumentation()` returns has a `dispose()` that ends open tool spans but does not flush the client, and nothing else flushes before the exit.

With the setup the [Flue manual setup page](https://docs.sentry.io/platforms/javascript/guides/flue/manual-setup/) shows, a review run of a few seconds (3 agent spans, 6 model calls, 4 tool calls) sent nothing: the receiver got 0 envelopes. In a longer run the SDK sent a span envelope about every 5 seconds, so whatever is still buffered at the exit is lost.

## Workaround required today

Register a second instrumentation before Sentry's, so Flue disposes it after Sentry's has ended its spans:

```ts
instrument({
  key: Symbol.for('app.sentry-flush'),
  observe: () => {},
  interceptor: (_operation, _ctx, next) => next(),
  async dispose() {
    await Sentry.flush(5000);
  },
});
instrument(Sentry.createFlueInstrumentation());
```

Flue's own `flue add tooling sentry` blueprint did the same in its bridge's `dispose`.

## Expected behavior

The instrumentation's `dispose()` awaits `Sentry.flush()` after ending its spans, so a `flue run` job delivers everything with the documented setup.
