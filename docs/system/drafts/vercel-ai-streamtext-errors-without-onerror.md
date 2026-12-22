<!-- Filed 2026-12-21: https://github.com/getsentry/sentry-javascript/issues/27731 -->

# Vercel AI: report `streamText` errors when the app hasn't set `onError`

### Problem Statement

When the model provider fails during `streamText`, the AI SDK doesn't throw. It [puts the error in the stream](https://ai-sdk.dev/docs/ai-sdk-core/generating-text#onerror-callback) and calls `onError`, which only logs to the console by default. So if the app doesn't set `onError`, the spans are marked as failed but Sentry gets no error event. That means no issue and no issue alert.

This uses a mock model and a fake DSN, so it needs no keys. Tested with `@sentry/node` 11.29.0 on `ai` 7.1.17 and 6.0.352 (on 6, use `MockLanguageModelV3`).

`npm i @sentry/node@11.29.0 ai@7.1.17`

```js
// instrument.mjs
import * as Sentry from '@sentry/node';

Sentry.init({
  dsn: 'https://public@example.invalid/1',
  tracesSampleRate: 1,
  beforeSendSpan(span) {
    if (JSON.stringify(span).includes('gen_ai.')) console.log(`  span: ${span.name}, ${span.status}`);
    return span;
  },
  beforeSend(event) {
    console.log(`  error event: ${event.exception.values[0].value}`);
    return event;
  },
});
```

```js
// repro.mjs
import * as Sentry from '@sentry/node';
import { streamText } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';

const model = new MockLanguageModelV4({
  doStream: async () => {
    throw new Error('provider is down');
  },
});

console.log('without onError');
await streamText({ model, prompt: 'hi' }).consumeStream();
await Sentry.flush(500);

console.log('with onError');
await streamText({ model, prompt: 'hi', onError: ({ error }) => Sentry.captureException(error) }).consumeStream();
await Sentry.flush(500);
```

`node --import ./instrument.mjs repro.mjs`

```
without onError
  span: generate_content mock-model-id, error
  span: invoke_agent, error
with onError
  span: generate_content mock-model-id, error
  span: invoke_agent, error
  error event: provider is down
```

### Solution Brainstorm

When `streamText` fails and the app hasn't set `onError`, report the error. If the app has set `onError`, leave it alone, because the app may be retrying, switching models or reporting it already.

The SDK already does this in similar cases:

- Vercel AI tool errors [are captured](https://github.com/getsentry/sentry-javascript/blob/c1af3050631e281728b4aadec5501c6d8579be69/packages/server-utils/src/integrations/vercel-ai/vercel-ai-orchestrion-subscriber.ts#L695-L705) because the AI SDK swallows them.
- Anthropic stream errors [are captured](https://github.com/getsentry/sentry-javascript/blob/c1af3050631e281728b4aadec5501c6d8579be69/packages/server-utils/src/ai/anthropic-ai/streaming.ts#L325-L333) "to avoid swallowing" them.

Things to work out:

- **AI SDK 7:** on 4 to 6, the integration gets the call's options, so it can check for `onError`. On 7, the `ai:telemetry` event for `streamText` doesn't include `onError`, so this may need a change in the AI SDK.
- **Duplicates:** after a failure, reading `result.text` throws a different error (`NoOutputGeneratedError`). If the app doesn't catch it, one failure could create two events.
- **Cancelled calls** shouldn't be reported.

If you'd rather not capture these automatically, could the [Vercel AI docs](https://docs.sentry.io/platforms/javascript/guides/node/configuration/integrations/vercelai/) say that `streamText` needs `onError: ({ error }) => Sentry.captureException(error)`?

### Additional Context

#27465 fixed the span status for errors in the middle of a stream. This is about the missing error event.
