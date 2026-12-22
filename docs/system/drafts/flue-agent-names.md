# Flue names the subagent span after its parent

> Fixed for agent spans in `@sentry/node` 11.29.0 by [sentry-javascript#27453](https://github.com/getsentry/sentry-javascript/pull/27453).
> Model and tool spans still leave the app without the caller’s name. Hosted Sentry fills it in from the agent span. The steps below show the behavior in 11.27.0.

---

`review-lead` delegates to `correctness-reviewer`. Both `invoke_agent` spans say `review-lead`, including the span under `execute_tool task`. This attributes the helper’s work to its parent.

Use `task_start.agent` for the nested span’s name and `gen_ai.agent.name`. Keep the parent’s name unchanged.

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

`src/agents/review.ts`

```ts
'use agent';
import { instrument, useModel, useSubagent } from '@flue/runtime';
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

export function ReviewLead() {
  useModel('openrouter/x-ai/grok-4.5');
  useSubagent({
    name: 'correctness-reviewer', description: 'Reviews a diff.',
    agent: () => 'You review diffs.', model: 'openrouter/openai/gpt-5.6-luna',
  });
  return 'You are the lead reviewer.';
}
ReviewLead.agentName = 'review-lead';
```

`review.mjs`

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
    type: 'function', function: { name: 'task', arguments: '{"agent":"correctness-reviewer","prompt":"Review the change."}' } }] }
    : { role: 'assistant', content: 'Done.' });
  const last = { ...chunk({}, call ? 'tool_calls' : 'stop'), usage: { prompt_tokens: 11, completion_tokens: 2, total_tokens: 13 } };
  return Promise.resolve(new Response(
    [first, last].map(c => 'data: '+JSON.stringify(c)+'\n\n').join('')+'data: [DONE]\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } }));
};
```

```sh
node --import ./review.mjs --import @sentry/node/import node_modules/@flue/cli/bin/flue.mjs run src/agents/review.ts --message Hi
```

Find the two agent spans. The nested call has its own model and instructions, but [the integration reads the lead’s name](https://github.com/getsentry/sentry-javascript/blob/11.27.0/packages/server-utils/src/ai/flue/index.ts#L176-L186). The explicit flush makes both spans visible.

</details>
