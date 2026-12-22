<!-- Filed 2026-12-22: https://github.com/getsentry/sentry-javascript/issues/27735 -->

# Let pi-durable apps set the agent name and conversation ID

### Problem Statement

We run three pi-durable agents on each ticket: a triager, a fixer and a reviewer. In Sentry, all three are unnamed and one ticket shows up as three conversations.

With `@sentry/cloudflare` 11.29.0, `piDurableIntegration` sets no `gen_ai.agent.name`. It takes `gen_ai.conversation.id` from the session ID pi-durable makes for each conversation, and each of our agents has its own. The integration has no option for either, and its span hooks don't run for `invoke_agent`.

We work around both:

- **Agent name:** a `spanStart` listener sets `gen_ai.agent.name` on every `gen_ai.*` span.
- **Conversation ID:** we overwrite pi-durable's stored session ID with the ticket key. This also changes the session ID the model provider receives.

```ts
conversationCreated: async (tx, conversation) => {
  const provider = await tx.doc(ProviderDoc, conversation.id);
  provider.sessionId = ticketKey;
},
```

### Solution Brainstorm

Let an app set the agent name and conversation ID for each Harness. Setting them once on the integration isn't enough, because Harnesses in the same Worker isolate share one SDK client.

Cloudflare's `piTracing()` in `agents` 0.35.1 has both as options. Each takes a string or a function called once per run:

```ts
agentName?: string | ((run: PiRun) => string | undefined);
conversationId?: string | ((run: PiRun) => string);
```

#27282 already adds an internal agent name per Harness, but only Flue 3 sets it.

### Additional Context

Our workarounds: [agent name](https://github.com/getsentry/sentry-agent-tracing-examples/blob/393dd43/examples/coding-factory/js-pi-durable/src/sentry/worker.ts#L67-L96), [conversation ID](https://github.com/getsentry/sentry-agent-tracing-examples/blob/393dd43/examples/coding-factory/js-pi-durable/src/sentry/conversation-id.ts).
