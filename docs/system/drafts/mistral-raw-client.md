# Mistral traces the model calls. The application runs the tool.

**Keep local.** The [cookbook example](../../../mistral-support/) uses a raw model client. The app chooses the agent name, the turn boundary and the code behind `lookup_order`. The SDK can see the request for a tool but cannot know when that local function actually runs.

With Node SDK 11.14.0 and Mistral SDK 3.5.0, the default setup records the two model calls. The optional helpers connect the calls and the lookup under one agent per question. On a failed lookup only the first model call runs, and the trace contains a failed tool span and an error event.

The model spans omit the caller name on the wire. The [first question](https://sentry-developer-experience.sentry.io/explore/traces/trace/fff30e749ecd474793975615ff2f2290/), [follow-up](https://sentry-developer-experience.sentry.io/explore/traces/trace/b8deaea8727c47ce9ae5bbd9dde65873/) and [separate conversation](https://sentry-developer-experience.sentry.io/explore/traces/trace/5b788693106941c5baaa8955f9cf96f5/) had distinct traces. Hosted Sentry attributed all nine model and tool calls to Order Support. Keep the hosted check required. Neither observation establishes a defect to file.
