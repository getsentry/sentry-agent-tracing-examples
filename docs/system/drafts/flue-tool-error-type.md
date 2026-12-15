# Flue reports TypeError on the event but omits it from the tool span

> Evidence for the [tool error discussion](https://github.com/getsentry/sentry-javascript/discussions/27457).
> Attach this to the tool error discussion only if the SDK team needs a JavaScript case.

---

`post_review` throws `TypeError`. The event contains the exception class. The failed tool span lacks `error.type`.

[Flue’s error handler](https://github.com/getsentry/sentry-javascript/blob/11.27.0/packages/server-utils/src/ai/flue/utils.ts#L62-L81) already has a stable type for the event. The span could reuse it without copying the exception message.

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

`src/agents/poster.ts`

```ts
'use agent';
import { instrument, useModel, useTool } from '@flue/runtime';
import * as Sentry from '@sentry/node';
Sentry.init({ dsn: process.env.SENTRY_DSN, tracesSampleRate: 1.0 });
// `flue run` exits without flushing (separate issue), so flush first.
instrument({
  key: Symbol.for('app.sentry-flush'),
  observe: () => {},
  interceptor: (_operation, _ctx, next) => next(),
  async dispose() { await Sentry.flush(5000); },
});
instrument(Sentry.createFlueInstrumentation());

export function Poster() {
  useModel('openrouter/x-ai/grok-4.5');
  useTool({
    name: 'post_review', description: 'Post the review.',
    async run() { throw new TypeError('GitHub rejected the comment'); },
  });
  return 'You post reviews.';
}
```

`poster.mjs`

```js
let calls = 0;
const send = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input.url ?? input);
  if (url.hostname !== 'openrouter.ai') return send(input, init);
  const chunk = (delta, finish_reason = null) => ({
    id: 'r1', object: 'chat.completion.chunk', model: 'x-ai/grok-4.5', created: 1,
    choices: [{ index: 0, delta, finish_reason }]
  });
  const call = ++calls === 1;
  const first = chunk(call ? { role: 'assistant', tool_calls: [{ index: 0, id: 'call1',
    type: 'function', function: { name: 'post_review', arguments: '{}' } }] }
    : { role: 'assistant', content: 'Done.' });
  const last = { ...chunk({}, call ? 'tool_calls' : 'stop'), usage: { prompt_tokens: 11, completion_tokens: 2, total_tokens: 13 } };
  return Promise.resolve(new Response(
    [first, last].map(c => 'data: '+JSON.stringify(c)+'\n\n').join('')+'data: [DONE]\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } }));
};
```

```sh
node --import ./poster.mjs --import @sentry/node/import node_modules/@flue/cli/bin/flue.mjs run src/agents/poster.ts --message Hi
```

Compare the `TypeError` event with the attributes on `execute_tool post_review`. The tool throws locally and contacts no external service.

</details>
