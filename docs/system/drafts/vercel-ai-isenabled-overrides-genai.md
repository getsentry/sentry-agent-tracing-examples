<!-- Filed 2026-12-21: https://github.com/getsentry/sentry-javascript/issues/27730 -->

# Vercel AI: `isEnabled: true` sends prompts and replies even when `dataCollection.genAI` is off

**SDK:** `@sentry/node` 11.29.0
**Framework version:** `ai` 6.0.352, Node 26.15.1

### Steps to Reproduce

I turned off AI inputs and outputs in `Sentry.init`, then made an AI SDK 6 call with `experimental_telemetry: { isEnabled: true }`. This uses a mock model and a fake DSN, so it needs no keys.

`npm i @sentry/node@11.29.0 ai@6.0.352`

```js
// instrument.mjs
import * as Sentry from '@sentry/node';

Sentry.init({
  dsn: 'https://public@example.invalid/1',
  tracesSampleRate: 1,
  dataCollection: { genAI: { inputs: false, outputs: false } },
  beforeSendSpan(span) {
    const json = JSON.stringify(span);
    if (json.includes('gen_ai.')) {
      console.log(`  ${span.name}: prompt=${json.includes('MY PROMPT')} reply=${json.includes('MY REPLY')}`);
    }
    return span;
  },
});
```

```js
// repro.mjs
import * as Sentry from '@sentry/node';
import { generateText } from 'ai';
import { MockLanguageModelV3 } from 'ai/test';

const model = new MockLanguageModelV3({
  doGenerate: async () => ({
    content: [{ type: 'text', text: 'MY REPLY' }],
    finishReason: { unified: 'stop', raw: 'stop' },
    usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
    warnings: [],
  }),
});

for (const experimental_telemetry of [
  { functionId: 'assistant' },
  { functionId: 'assistant', isEnabled: true },
]) {
  console.log(JSON.stringify(experimental_telemetry));
  await generateText({ model, prompt: 'MY PROMPT', experimental_telemetry });
  await Sentry.flush(500);
}
```

`node --import ./instrument.mjs repro.mjs`

### Expected Result

No prompts or replies on the spans in either case, because `dataCollection.genAI` is off.

### Actual Result

Adding `isEnabled: true` puts both on the spans:

```
{"functionId":"assistant"}
  generate_content mock-model-id: prompt=false reply=false
  invoke_agent assistant: prompt=false reply=false
{"functionId":"assistant","isEnabled":true}
  generate_content mock-model-id: prompt=true reply=true
  invoke_agent assistant: prompt=true reply=true
```

With AI SDK 7 (`ai` 7.1.17), the same option doesn't do this. The prompt and reply stay off.

### Additional Context

This looks deliberate. [The code](https://github.com/getsentry/sentry-javascript/blob/9ddb937d6cd17cd5dcd4a4a131d07d9b7482547d/packages/server-utils/src/integrations/vercel-ai/vercel-ai-orchestrion-subscriber.ts#L766-L776) treats `isEnabled: true` as "record inputs and outputs" unless the call says otherwise, and #17414 was closed last year with that explanation, pointing to the docs.

I think it's worth another look because:

- The docs don't mention it anymore. The sentence quoted in #17414 was removed in getsentry/sentry-docs#18925. The [integration page](https://docs.sentry.io/platforms/javascript/guides/node/configuration/integrations/vercelai/#recordinputs) now only says that `recordInputs` follows `dataCollection.genAI.inputs`.
- In v11, `genAI` is on by default. If it's off, someone turned it off on purpose.
- `isEnabled: true` reads as "turn on tracing", not "send my prompts".

Could `dataCollection.genAI: false` win over `isEnabled: true`, with an explicit `recordInputs: true` or `recordOutputs: true` on the call still able to turn it back on? If the current behavior should stay, could the docs mention it again?

Workarounds that work today: leave out `isEnabled` (`functionId` still works without it), or set `recordInputs: false` and `recordOutputs: false` on the call or on `vercelAIIntegration`.
