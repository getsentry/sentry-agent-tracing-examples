# Conversations shows a tool’s prompt as a second user message

[Reproduction shared with the SDK team](https://github.com/getsentry/sentry-javascript/issues/27582#issuecomment-7824631562) · [Earlier hosted traces and local replay](../../../tools/checker/outcomes.md#eve-who-asked-the-question)

Conversations can show a prompt written by a tool as if the user had typed it.

I sent **one** message, `User question`. The agent called a tool named `ask`, which sent `Internal question` to a second model. Both prompts appeared as top-level user messages when I replayed the seven AI spans locally in [Sentry’s Messages panel](https://github.com/getsentry/sentry/blob/0ede0e4bd4c5b2b33adc51d6efda46f7d49240cb/static/app/views/explore/conversations/components/messagesPanel.tsx#L94-L111).

```text
workflow
├─ invoke_agent outer       requests ask, then ends
├─ execute_tool ask
│  └─ invoke_agent inner    receives “Internal question”
└─ invoke_agent outer       replies “Done”
```

The [viewer follows parent IDs](https://github.com/getsentry/sentry/blob/0ede0e4bd4c5b2b33adc51d6efda46f7d49240cb/static/app/views/explore/conversations/utils/conversationMessages.ts#L648-L670). It can reach the tool from the inner call, but it can’t reach the outer agent from the tool. Both prompts legitimately have the role `user` in their respective model calls.

In a copy of the trace, pointing the tool at the first agent span moved the internal question into the tool details. That span had already ended. With one agent span covering the full turn, the transcript showed one user message, the tool details held the internal question, and the agent’s timing included the tool. Could we use this case to check the [proposed span per run](https://github.com/getsentry/sentry-javascript/issues/27582) if Eve exposes `runInContext`?

<details>
<summary>Reproduce the span links with Node 24 and npm</summary>

Paste the block into Bash. Eve runs one eval with fixed model replies. The SDK records the spans automatically and the transport discards them after local inspection. No account or API key is needed.

```sh
(
set -eu
cd "$(mktemp -d)"
printf '%s\n' '{"name":"outer","private":true,"type":"module"}' > package.json
npm install @sentry/node@11.28.0 eve@1.18.0 ai@7.1.14 zod@4.6.7
mkdir -p agent/tools agent/instrumentation evals
echo 'Use ask once.' > agent/instructions.md

cat > agent/agent.ts <<'EOF'
import { defineAgent } from 'eve'
import { mockModel } from 'eve/evals'

export default defineAgent({
  model: mockModel(({ toolResults }) => toolResults.length
    ? 'Done'
    : { toolCalls: [{ name: 'ask', input: {} }] }),
})
EOF

cat > agent/tools/ask.ts <<'EOF'
import { defineTool } from 'eve/tools'
import { mockModel } from 'eve/evals'
import { generateText } from 'ai'
import { z } from 'zod'

export default defineTool({
  description: 'Ask another model',
  inputSchema: z.object({}),
  async execute() {
    const { text } = await generateText({
      model: mockModel('OK'),
      prompt: 'Internal question',
      telemetry: { functionId: 'inner' },
    })
    return text
  },
})
EOF

cat > agent/instrumentation/sentry.ts <<'EOF'
import { appendFileSync } from 'node:fs'
import * as Sentry from '@sentry/node'
import { defineInstrumentation } from 'eve/instrumentation'

export default defineInstrumentation(Sentry.eveInstrumentation({
  dsn: 'https://public@example.invalid/1',
  tracesSampleRate: 1,
  transport: () => ({ send: async () => ({}), flush: async () => true }),
  beforeSendSpan(span) {
    if (span.attributes['gen_ai.operation.name']) {
      appendFileSync('spans.jsonl', JSON.stringify(span) + '\n')
    }
    return span
  },
}))
EOF

cat > evals/evals.config.ts <<'EOF'
import { defineEvalConfig } from 'eve/evals'
export default defineEvalConfig({})
EOF

cat > evals/one.eval.ts <<'EOF'
import { defineEval } from 'eve/evals'
export default defineEval({
  async test(t) {
    await t.send('User question')
    t.succeeded()
    t.calledTool('ask')
  },
})
EOF

EVE_TELEMETRY_DISABLED=1 npx eve eval
node --input-type=module <<'EOF'
import { readFileSync } from 'node:fs'
const spans = readFileSync('spans.jsonl', 'utf8').trim().split('\n').map(JSON.parse)
const tool = spans.find(s => s.name === 'execute_tool ask')
const outer = spans.find(s => s.name === 'invoke_agent outer')
const inner = spans.find(s => s.name === 'invoke_agent inner')
console.log('Tool and outer share a parent:', tool.parent_span_id === outer.parent_span_id)
console.log('Outer ended before tool started:', outer.end_timestamp <= tool.start_timestamp)
console.log('Tool owns inner:', inner.parent_span_id === tool.span_id)
console.log('Inner input:', inner.attributes['gen_ai.input.messages'])
EOF
)
```

The three checks print `true`. The inner input is `[{"role":"user","content":"Internal question"}]`. The command checks SDK output only. For the separate local panel check I mapped the SDK spans to the conversation API fields, preserving the original parent IDs. I haven’t checked the deployed UI with this example.

</details>

Both changes were experiments on copies. A live integration still needs to preserve the relationship when [Eve resumes a turn in a new request](https://github.com/getsentry/sentry-javascript/blob/7407f206be07276aac0767834b44bc262e7c4d33/packages/server-utils/src/eve.ts#L41-L45).
