# A failed pi-durable tool span lacks error.type

The bash tool fails once and succeeds on retry. The run succeeds. With `@sentry/node` 11.28.0 the failed attempt has error status but a search for `has:error.type` would miss it.

## Released SDK → [draft SDK fix](https://github.com/getsentry/sentry-javascript/pull/27475)

The last column on each tool line is `error.type`. The [shared convention](https://github.com/getsentry/sentry-javascript/discussions/27457) is still under discussion.

```diff
- execute_tool bash error undefined
+ execute_tool bash error tool_error
  execute_tool bash ok undefined
  run done
```

<details>
<summary>Reproduce with Node 24 and npm</summary>

Paste this block into Bash. The built-in bash tool runs `exit 1`, then `exit 0`. The model replies are scripted, storage is in memory, and the transport discards the spans after local inspection.

```sh
(
set -eu
cd "$(mktemp -d)"
npm init -y >/dev/null
npm install @sentry/node@11.28.0 @earendil-works/pi-durable@1.10.0 @earendil-works/pi-ai@1.10.0 @earendil-works/chord@1.10.0
node --input-type=module <<'EOF'
import * as Sentry from '@sentry/node'
Sentry.init({
  dsn: 'https://public@example.invalid/1',
  tracesSampleRate: 1,
  transport: () => ({ send: async () => ({}), flush: async () => true }),
  beforeSendSpan(span) {
    if (span.name === 'execute_tool bash') {
      console.log(span.name, span.status, span.attributes['error.type'])
    }
    return span
  },
})

// Load pi-durable after Sentry.init so the SDK can instrument it.
const { BACKGROUND_CONTEXT: ctx } = await import('@earendil-works/chord/context')
const { createModels, fauxProvider, fauxAssistantMessage, fauxToolCall } = await import('@earendil-works/pi-ai')
const { Harness, MemoryStorage, createRegistry } = await import('@earendil-works/pi-durable')
const { NodeExecutionEnv } = await import('@earendil-works/pi-durable/env/node')
const { CodingTools } = await import('@earendil-works/pi-durable/tools')

const fake = fauxProvider()
const bash = command => fauxAssistantMessage(fauxToolCall('bash', { command }), { stopReason: 'toolUse' })
fake.setResponses([bash('exit 1'), bash('exit 0'), fauxAssistantMessage('Done')])
const models = createModels()
models.setProvider(fake.provider)
const registry = createRegistry()
registry.install(CodingTools)
const env = () => new NodeExecutionEnv({ cwd: process.cwd() })
const harness = await Harness.open(new MemoryStorage(), { models, registry, env }, ctx)
const { provider, id: modelId } = fake.getModel()
const root = await harness.root(ctx, { agent: { model: { provider, modelId } } })
const job = await root.submit({ type: 'input', content: 'Run the commands' }, ctx)
console.log('run', (await job.wait(ctx)).status)
await harness.close(ctx)
await Sentry.close(2000)
EOF
)
```

</details>
