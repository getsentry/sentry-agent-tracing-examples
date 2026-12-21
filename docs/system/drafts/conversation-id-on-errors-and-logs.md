# Opt in to a conversation ID on errors and logs

[Feature request](https://github.com/getsentry/sentry-agent-tracing-examples/issues/17) · [Separate hosted log search investigation](log-search-conversation-id.md)

[`setConversationId`](https://docs.sentry.io/platforms/javascript/guides/node/configuration/apis/#setconversationid) promises to tag AI spans. An app that wants the same ID on errors and logs can set a tag and an attribute on the same scope. Would a documented opt-in recipe help developers connect all three without changing what the SDK collects by default?

## Reproduce with Node 24 and npm

Paste the block into Bash. It creates an AI span directly to isolate the SDK’s behavior. It sends nothing to Sentry.

```sh
(
set -eu
cd "$(mktemp -d)"
npm init -y >/dev/null
npm install @sentry/node@11.28.0
node --input-type=module <<'JS'
import * as Sentry from '@sentry/node'
const key = 'gen_ai.conversation.id'
Sentry.init({
  dsn: 'https://public@example.invalid/1',
  tracesSampleRate: 1,
  transport: () => ({ send: async () => ({}), flush: async () => true }),
  beforeSendSpan(span) {
    console.log(span.name, 'span', span.attributes[key])
    return span
  },
  beforeSendLog(log) {
    console.log(log.message, 'log', log.attributes?.[key])
    return null
  },
  beforeSend(event) {
    console.log(event.message, 'event', event.tags?.[key])
    return null
  },
})
for (const mode of ['automatic', 'explicit']) {
  await Sentry.withIsolationScope(async scope => {
    Sentry.setConversationId('case-42')
    if (mode === 'explicit') {
      scope.setTag(key, 'case-42')
      scope.setAttribute(key, 'case-42')
    }
    Sentry.startSpan({ name: mode, op: 'gen_ai.invoke_agent' }, () => {
      Sentry.logger.info(mode)
      Sentry.captureMessage(mode, 'error')
    })
  })
}
await Sentry.close(2000)
JS
)
```

The two scopes use the same ID. The second sets a tag for errors and an attribute for logs once on the isolation scope.

| SDK output | Automatic | Explicit |
| --- | --- | --- |
| AI span attribute | `case-42` | `case-42` |
| Log attribute | `undefined` | `case-42` |
| Error event tag | `undefined` | `case-42` |
