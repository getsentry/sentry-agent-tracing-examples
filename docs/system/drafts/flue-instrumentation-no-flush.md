# Flue CLI exits before the SDK sends the trace

> **Filed** · [getsentry/sentry-javascript#27448](https://github.com/getsentry/sentry-javascript/issues/27448) · [Proposed fix in sentry-javascript#27449](https://github.com/getsentry/sentry-javascript/pull/27449)

---

`flue run` prints its reply and exits successfully. With `createFlueInstrumentation()` alone, Sentry Local receives zero spans. Awaiting `Sentry.flush(2000)` during disposal delivers both `invoke_agent` and `chat` for the same reply.

Could [the integration’s dispose hook](https://github.com/getsentry/sentry-javascript/blob/11.27.0/packages/server-utils/src/ai/flue/index.ts#L256-L267) drain pending telemetry before the CLI exits? If shutdown belongs to the app, please show the flush in the CLI setup.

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
npm init -y
npm pkg set type=module
npm install @sentry/node@11.27.0 @flue/runtime@2.3.1 @flue/cli@2.3.1 @earendil-works/pi-ai@1.9.0 valibot@1.6.0
mkdir -p src/agents
export OPENROUTER_API_KEY=local
```

Use Node 24 in an empty directory. This fixture intercepts the model request. No provider key is needed.

`src/agents/hello.ts`

```ts
'use agent';
import { instrument, useModel } from '@flue/runtime';
import * as Sentry from '@sentry/node';

Sentry.init({ dsn: process.env.SENTRY_DSN, tracesSampleRate: 1 });
const tracing = Sentry.createFlueInstrumentation();
const dispose = tracing.dispose;
if (process.env.DRAIN === '1') {
  tracing.dispose = async () => {
    await dispose();
    await Sentry.flush(2000);
  };
}
instrument(tracing);

export function Hello() {
  useModel('openrouter/x-ai/grok-4.5');
  return 'Say hello.';
}
```

`reply.mjs`

```js
const send = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input.url ?? input);
  if (url.hostname !== 'openrouter.ai') return send(input, init);
  const chunk = (delta, finish_reason = null) => ({
    id: 'r1', object: 'chat.completion.chunk', model: 'x-ai/grok-4.5', created: 1,
    choices: [{ index: 0, delta, finish_reason }]
  });
  const first = chunk({ role: 'assistant', content: 'Hello!' });
  const last = { ...chunk({}, 'stop'), usage: { prompt_tokens: 11, completion_tokens: 2, total_tokens: 13 } };
  return Promise.resolve(new Response(
    [first, last].map(c => 'data: '+JSON.stringify(c)+'\n\n').join('')+'data: [DONE]\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } }));
};
```

```sh
node --import ./reply.mjs --import @sentry/node/import node_modules/@flue/cli/bin/flue.mjs run src/agents/hello.ts --message Hi
DRAIN=1 node --import ./reply.mjs --import @sentry/node/import node_modules/@flue/cli/bin/flue.mjs run src/agents/hello.ts --message Hi
```

Both runs should print `Hello!` and exit 0. Only the second sends a trace. The fixture replaces network I/O for the model, so there is no provider HTTP span.

The [Flue 2 blueprint](https://cdn.jsdelivr.net/npm/@flue/cli@2.3.1/docs/ecosystem/tooling/sentry.md) explicitly flushes. The [Sentry setup guide](https://docs.sentry.io/platforms/javascript/guides/flue/manual-setup/) shows the SDK integration in a server. A short-lived command needs the same shutdown protection.

</details>
