# Set the calling agent’s name on Mastra tool spans

> **No further SDK change planned.** The hosted caller filter works. [Closed proposal in sentry-javascript#27452](https://github.com/getsentry/sentry-javascript/pull/27452)

---

The `venue-agent` agent and chat spans both carry `gen_ai.agent.name`. The nested `execute_tool findVenue` span has no agent name. Hosted Sentry already supplied the correct caller for all six sampled tools. The proposed change would have brought the outgoing data into line with the SDK specification.

Set [the calling agent’s name](https://github.com/getsentry/sentry-docs/blob/master/develop-docs/sdk/telemetry/traces/modules/ai-agents.mdx#execute-tool-span) from the closest `agent_run` ancestor, including when agents delegate.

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

Compare `gen_ai.agent.name` on all three spans. Expect `venue-agent` on the tool too. [The tool attribute helper](https://github.com/getsentry/sentry-javascript/blob/11.27.0/packages/server-utils/src/ai/mastra/utils.ts#L241) currently sets only tool fields.

</details>
