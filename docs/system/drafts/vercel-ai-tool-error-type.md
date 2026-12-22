# Vercel AI omits PaymentNotFoundError from the failed tool span

> Fixed in `@sentry/node` 11.29.0 by [sentry-javascript#27601](https://github.com/getsentry/sentry-javascript/pull/27601) for thrown errors and [sentry-javascript#27583](https://github.com/getsentry/sentry-javascript/pull/27583) for returned MCP errors. The steps below show the behavior in 11.27.0.
>
> Evidence for the [tool error discussion](https://github.com/getsentry/sentry-javascript/discussions/27457).
> Use alongside the Flue evidence. Returned MCP errors have a different cause.
> The [MCP client](../../../tools/checker/mcp-client/README.md#what-each-example-still-checks) handles a normal return with `isError: true`.

---

When `refund` throws `PaymentNotFoundError`, the event includes its class. The failed `execute_tool refund` span lacks `error.type`. [The tool error handler](https://github.com/getsentry/sentry-javascript/blob/11.27.0/packages/server-utils/src/integrations/vercel-ai/vercel-ai-dc-subscriber.ts#L1062-L1084) has the exception and could reuse its name.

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

`throw.mjs`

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
class PaymentNotFoundError extends Error { name = 'PaymentNotFoundError'; }
await generateText({ model, prompt: 'Refund order 1042.',
  tools: { refund: tool({ inputSchema: z.object({}),
    execute: async () => { throw new PaymentNotFoundError('No payment'); } }) } });
await Sentry.flush(2000);
```

```sh
node --import ./instrument.mjs throw.mjs
```

Compare the tool span to the exception event. Replacing the initialization with the following hook added the class to the span.

```js
Sentry.init({ dsn: process.env.SENTRY_DSN, tracesSampleRate: 1, integrations: [
  Sentry.vercelAIIntegration({ onSpanEnd: (span, _call, result) => {
    const output = result.response?.output;
    if (output?.type === "tool-error") span.setAttribute("error.type", output.error?.name ?? "Error");
  } }),
] });
```

</details>
