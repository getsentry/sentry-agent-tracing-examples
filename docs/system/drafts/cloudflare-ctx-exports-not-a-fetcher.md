# Draft upstream issue: `ctx.exports` entrypoints stop being Fetchers under `instrumentDurableObjectWithSentry`

**Target repo:** `getsentry/sentry-javascript`
**Status:** draft (do not file without repo owner approval)

## Summary

With `@sentry/cloudflare` 11.23.0, a Durable Object wrapped by `instrumentDurableObjectWithSentry` sees `this.ctx.exports` through `instrumentEnv`, which returns proxies. Calling a loopback entrypoint, `this.ctx.exports.MyEntrypoint({ props })`, gives back a proxy, not a real `Fetcher`. Workers APIs that check the type reject it. For example, the container egress API fails like this:

```
Failed to execute 'interceptOutboundHttp' on 'Container': parameter 2 is not of type 'Fetcher'.
```

## Reproduce

```ts
import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";

export class Egress extends WorkerEntrypoint {
  fetch() { return new Response("ok"); }
}

class Box extends DurableObject {
  async start() {
    const route = this.ctx.exports.Egress({ props: {} });
    await this.ctx.container!.interceptOutboundHttp("example.internal", route); // throws
  }
}
export const BoxObject = Sentry.instrumentDurableObjectWithSentry(options, Box);
```

Without the Sentry wrapper the same code works.

## Workaround

Import the module's own exports, which Sentry does not wrap: `import { exports } from "cloudflare:workers"`. Requests through it carry no trace headers.

## Ask

Have `instrumentEnv` hand back the real binding when a Workers API needs it, or skip `exports` entries that are passed to platform APIs. Or document that `ctx.exports` values are proxies.

Found in `examples/coding-factory/js-pi-durable` (`src/runtime/sandbox-object.ts`).
