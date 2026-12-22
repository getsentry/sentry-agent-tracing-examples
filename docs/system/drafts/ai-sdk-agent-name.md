# The Vercel AI tool and model events already carry functionId

> Fixed in `@sentry/node` 11.29.0 by [sentry-javascript#27455](https://github.com/getsentry/sentry-javascript/pull/27455) for [function IDs on model and tool spans](https://github.com/getsentry/sentry-javascript/issues/27322).
>
> Agent names are a separate question. [Using the function ID as an agent name](https://github.com/getsentry/sentry-javascript/issues/20041) was declined. Keep the agent-name check visible until the SDK reports an actual name.

---

`onSpanStart` already receives `event.functionId` for model and tool calls. Copying it to `gen_ai.function_id` in the hook took coverage from one of three spans to all three.

[The model and tool builders](https://github.com/getsentry/sentry-javascript/blob/11.27.0/packages/server-utils/src/integrations/vercel-ai/vercel-ai-dc-subscriber.ts#L707-L744) could reuse the agent builder’s assignment.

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
npm install @sentry/node@11.27.0 @openrouter/ai-sdk-provider@3.1.0 ai@7.1.4 zod@4
```

Use Node 24. The provider returns a scripted reply in memory.

`instrument.mjs`

```js
import * as Sentry from '@sentry/node';
Sentry.init({ dsn: process.env.SENTRY_DSN, tracesSampleRate: 1 });
```

`id.mjs`

```js
import * as Sentry from '@sentry/node';
import { generateText, tool } from 'ai';
import { createOpenRouter } from '@openrouter/ai-sdk-provider';
import { z } from 'zod';

const model = createOpenRouter({ apiKey: 'local', fetch: async () =>
  Response.json({ id: 'r', created: 1, model: 'test', choices: [{ index: 0,
    finish_reason: 'tool_calls', message: { role: 'assistant', content: null,
      tool_calls: [{ id: 't', type: 'function',
        function: { name: 'refund', arguments: '{}' } }] } }] })
})('openai/gpt-4o-mini');
await generateText({ model, prompt: 'Refund order 1042.',
  telemetry: { functionId: 'shop' },
  tools: { refund: tool({ inputSchema: z.object({}),
    execute: async () => 'Refund issued' }) } });
await Sentry.flush(2000);
```

```sh
node --import ./instrument.mjs id.mjs
```

Count `gen_ai.function_id` on the agent, model and tool spans. Repeat with this initialization in `instrument.mjs`.

```js
Sentry.init({
  dsn: process.env.SENTRY_DSN,
  tracesSampleRate: 1,
  integrations: [
    Sentry.vercelAIIntegration({
      onSpanStart: (span, { event }) => {
        if (typeof event.functionId === "string") span.setAttribute("gen_ai.function_id", event.functionId);
      },
    }),
  ],
});
```

</details>
