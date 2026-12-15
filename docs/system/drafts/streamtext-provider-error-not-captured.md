# Should streamText provider failures create an error event?

> **Question** · [getsentry/sentry-javascript](https://github.com/getsentry/sentry-javascript).
> Decide how to avoid duplicate reports for errors the app already handles.

---

A simulated provider 500 marks the model span as failed with `AI_APICallError`. The stream finishes without rejecting and the SDK emits no error event. Calling `captureException` in [the AI SDK’s onError callback](https://ai-sdk.dev/docs/ai-sdk-core/generating-text#onerror-callback) produces one.

Should the integration report this automatically, or should the guide recommend explicit capture for streaming calls?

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
npm install @sentry/node@11.27.0 @openrouter/ai-sdk-provider@3.1.0 ai@7.1.4
```

Use Node 24. The provider returns a scripted reply in memory.

`instrument.mjs`

```js
import * as Sentry from '@sentry/node';
Sentry.init({ dsn: process.env.SENTRY_DSN, tracesSampleRate: 1 });
```

`stream.mjs`

```js
import * as Sentry from "@sentry/node";
import { streamText } from "ai";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
const failingFetch = async () =>
  new Response(JSON.stringify({ error: { message: "upstream down", code: 500 } }),
    { status: 500, headers: { "content-type": "application/json" } });
const model = createOpenRouter({ apiKey: "test", fetch: failingFetch })("anthropic/claude-haiku-5.5");

const result = streamText({ model, maxRetries: 0, prompt: "hi" });
await result.consumeStream(); // resolves; the error goes to onError (default: console.error)
await Sentry.flush(2000);
```

```sh
node --import ./instrument.mjs stream.mjs
```

Repeat with `onError: ({ error }) => { Sentry.captureException(error) }` in the `streamText` options. Compare error event counts with retries disabled.

</details>
