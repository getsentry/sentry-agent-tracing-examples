# Mastra exports AI messages in three incompatible shapes

> [Proposed fix in sentry-javascript#27454](https://github.com/getsentry/sentry-javascript/pull/27454)

---

Our Mastra example uses an AI agent to plan parties. When asked for a venue for 40 guests, the agent recommended Harbour Hall. Sentry stored the recommendation, but [the Messages panel showed a blank reply](../../../tools/checker/outcomes.md#mastra-where-did-the-answer-go) when we replayed the conversation locally. We saw the same problem when the agent explained why it couldn’t cancel a booking.

The agent’s input is a string, chat input is an object containing `messages`, and the reply is an object with `text` and `files`. A consumer expecting a list of messages cannot read these fields consistently.

Normalize Mastra input and output to the [input](https://github.com/getsentry/sentry-conventions/blob/f4237c593d1fde91f89795a344fe032b9fff6820/schemas/gen_ai__input__messages.openapi.json) and [output](https://github.com/getsentry/sentry-conventions/blob/f4237c593d1fde91f89795a344fe032b9fff6820/schemas/gen_ai__output__messages.openapi.json) schemas. Each message should have a `role` and `parts`.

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
npm install @sentry/node@11.27.0 @openrouter/ai-sdk-provider@3.1.0 @mastra/core@1.89.0 @mastra/observability@1.25.1 zod@4
```

Use Node 24. The provider returns a scripted reply in memory.

`instrument.mjs`

```js
import * as Sentry from '@sentry/node';
Sentry.init({ dsn: process.env.SENTRY_DSN, tracesSampleRate: 1 });
```

`mastra.mjs`

```js
import * as Sentry from '@sentry/node';
import { Agent } from '@mastra/core/agent';
import { Mastra } from '@mastra/core/mastra';
import { createTool } from '@mastra/core/tools';
import { createOpenRouter } from '@openrouter/ai-sdk-provider';
import { z } from 'zod';

let calls = 0;
const model = createOpenRouter({ apiKey: 'local', fetch: async () => {
  const first = ++calls === 1;
  const message = first
    ? { role: 'assistant', content: null, tool_calls: [{ id: 't', type: 'function',
        function: { name: 'findVenue', arguments: '{"guests":40}' } }] }
    : { role: 'assistant', content: 'Harbour Hall' };
  return Response.json({ id: 'r'+calls, model: 'test', created: 1,
    usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 },
    choices: [{ index: 0, message, finish_reason: first ? 'tool_calls' : 'stop' }] });
}})('openai/gpt-4o-mini');
const findVenue = createTool({ id: 'findVenue', description: 'Find a venue',
  inputSchema: z.object({ guests: z.number() }), execute: async () => 'Harbour Hall' });
const agent = new Agent({ id: 'venue-agent', name: 'venue-agent', model,
  tools: { findVenue }, instructions: 'Use findVenue, then answer.' });
const mastra = new Mastra({ agents: { agent } });
const reply = await mastra.getAgent('agent').generate('Find a venue for 40 guests.');
console.log(calls, reply.text);
await Sentry.flush(2000);
```

```sh
node --import ./instrument.mjs mastra.mjs
```

The script prints `2 Harbour Hall`. Inspect `gen_ai.input.messages` and `gen_ai.output.messages` on the agent and chat spans. Decode JSON strings before comparing their shapes.

</details>
