# Show each Mastra provider call in the trace

> **Proposal** · [getsentry/sentry-javascript](https://github.com/getsentry/sentry-javascript).
> A different level of detail is a design choice. Keep total token usage unchanged.

---

One agent calls the model, runs a tool and calls the model again. Sentry reports one chat span for the full loop, so the two model latencies cannot be compared. A larger run had six calls and three chat spans.

Could we export one `gen_ai.chat` per `model_inference` and omit the aggregate `model_generation` span? If `model_step` already gives one span per request, it could serve the same purpose. Sum each call’s usage once on the parent to preserve [the integration’s duplicate prevention](https://github.com/getsentry/sentry-javascript/pull/23823).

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

The script prints `2 Harbour Hall`. Compare the two provider invocations to the single chat span. [The mapping](https://github.com/getsentry/sentry-javascript/blob/11.27.0/packages/server-utils/src/ai/mastra/constants.ts#L59) selects the generation.

</details>
