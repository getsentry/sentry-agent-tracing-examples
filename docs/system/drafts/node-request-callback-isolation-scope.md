<!-- Filed 2026-12-21: https://github.com/getsentry/sentry-javascript/issues/27733 -->

# Node v11: `setUser` in a request callback leaks to other requests, and errors lose their request data

**SDK:** `@sentry/node` 11.29.0 (also 11.0.0). Works in 10.78.2 with tracing on.
**Framework version:** Node 26.15.1 (same on 22.24.0 and 24.24.0)

### Steps to Reproduce

Read the request body with `req.on("data")` and `req.on("end")`, then call Sentry inside the `end` callback.

`npm i @sentry/node@11.29.0`, save as `repro.cjs`, run `node repro.cjs`. It sends nothing to Sentry.

```js
const http = require("node:http");
const Sentry = require("@sentry/node");

Sentry.init({
  dsn: "https://public@example.invalid/1",
  tracesSampleRate: 1,
  transport: () => ({ send: async () => ({}), flush: async () => true }),
  beforeSend(event) {
    console.log(event.exception.values[0].value, "| user:", event.user?.id, "| url:", event.request?.url);
    return null;
  },
});

const server = http.createServer((req, res) => {
  req.on("data", () => {});
  req.on("end", () => {
    const user = req.headers["x-user"];
    if (user) Sentry.setUser({ id: user });
    Sentry.captureException(new Error(user ? `request from ${user}` : "anonymous request"));
    res.end();
  });
});

server.listen(0, async () => {
  const url = `http://localhost:${server.address().port}/`;
  await fetch(url, { method: "POST", body: "hi", headers: { "x-user": "alice" } });
  await fetch(url, { method: "POST", body: "hi" });
  await Sentry.flush(1000);
  process.exit(0);
});
```

### Expected Result

This is what 10.78.2 prints. Each error has its own request, and the second request has no user:

```
request from alice | user: alice | url: http://localhost:49161/
anonymous request | user: undefined | url: http://localhost:49161/
```

### Actual Result

11.29.0 reports the anonymous request as alice, and both errors lose their request data:

```
request from alice | user: alice | url: undefined
anonymous request | user: alice | url: undefined
```

### Additional Context

Inside the callback, `getIsolationScope()` returns the default isolation scope instead of the request's. Anything set there, such as the user or tags, stays for later requests too. In this example, each error still has the right trace.

It also happens in Express 4 and 5, Koa and Fastify when the error is reported directly inside a listener on the raw request, such as a webhook handler that reads its own body. It can also affect `res.on("finish")` when the response is ended inside such a listener. I couldn't reproduce it in handlers that run after `express.json()` or `express.raw()`, Fastify's JSON parser, `koa-bodyparser` or Hono's `c.req.json()`.

**Likely cause:** the HTTP server integration calls [`bindScopeToEmitter(request)`](https://github.com/getsentry/sentry-javascript/blob/3ef3410a19aeaee8dfb96ee0b18b0b5e2e8e34fd/packages/node/src/integrations/http/httpServerSpansIntegration.ts#L207-L208), which restores the current scope but not the isolation scope. #21594 left it out on purpose because it's ["carried along by the active async context"](https://github.com/getsentry/sentry-javascript/blob/3ef3410a19aeaee8dfb96ee0b18b0b5e2e8e34fd/packages/core/src/tracing/bindScopeToEmitter.ts#L74-L75). That isn't true for these listeners: Node can fire them outside the request's async context. With OpenTelemetry, `withScope` brought the isolation scope back too, which would explain why v10 works, and why v11 works with `enableOpenTelemetrySetup: true`.

As a test, I changed `bindScopeToEmitter` to also capture the isolation scope and run listeners inside it. With tracing on, that fixed every case above. But MySQL, Postgres and outgoing HTTP responses use the same helper, so changing it could affect them.

**With tracing off** (no `tracesSampleRate`), v10 and v11 both have this problem, because the binding only happens when a request span is created.

Could the HTTP server integration restore the request's isolation scope for its request and response listeners, whether or not tracing is on, and leave the shared helper as it is?

**Workarounds:** wrap the listener in `AsyncResource.bind()` from `node:async_hooks` (works with tracing on or off), or set `enableOpenTelemetrySetup: true` (I only tested this with tracing on).
