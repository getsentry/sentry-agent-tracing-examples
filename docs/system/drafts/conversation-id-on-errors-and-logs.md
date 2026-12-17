# Opt in to a conversation ID on errors and logs

> **Hold** · [getsentry/sentry-javascript](https://github.com/getsentry/sentry-javascript).
> Explicit scope attributes put the ID in the payload. Automatic propagation would expand where user identifiers appear.

---

With `setConversationId("conv-123")`, both AI spans carry the ID. The exception and log in the same scope omit it. Explicit tagging and a scope attribute add it to both.

Would a documented opt-in recipe help apps correlate these signals without changing collection defaults?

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

`conv.mjs`

```js
import * as Sentry from '@sentry/node';
import { generateText } from 'ai';
import { createOpenRouter } from '@openrouter/ai-sdk-provider';

const model = createOpenRouter({ apiKey: 'local', fetch: async () =>
  Response.json({ id: 'r', created: 1, model: 'test', choices: [{ index: 0,
    finish_reason: 'stop', message: { role: 'assistant', content: 'OK' } }] })
})('openai/gpt-4o-mini');

await Sentry.withIsolationScope(async () => {
  Sentry.setConversationId('conv-123');
  await generateText({ model, prompt: 'Refund order 1042.' });
  Sentry.logger.info('refund.issued');
  Sentry.captureException(new Error('refund failed'));
});
await Sentry.flush(2000);
```

```sh
node --import ./instrument.mjs conv.mjs
```

Compare the AI spans with the error and log. Repeat after adding these lines immediately after `setConversationId`.

```js
Sentry.setTag("gen_ai.conversation.id", "conv-123");
Sentry.setAttribute("gen_ai.conversation.id", "conv-123");
```

To inspect fields missing from the terminal summary, copy `envelope_id` from a JSON line into `id`.

```sh
id=REPLACE_WITH_ENVELOPE_ID
curl -fsS "http://127.0.0.1:8969/envelope/$id"
```

</details>
