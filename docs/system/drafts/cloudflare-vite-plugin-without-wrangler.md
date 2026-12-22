# Draft upstream issue: `sentryCloudflareVitePlugin` needs wrangler even when the Worker isn't built by Wrangler

**Target repo:** `getsentry/sentry-javascript`
**Status:** the first problem below is fixed in 11.25.0 ([sentry-javascript#27272](https://github.com/getsentry/sentry-javascript/pull/27272)), and the coding factory no longer installs `wrangler`. [sentry-javascript#27317](https://github.com/getsentry/sentry-javascript/pull/27317) proposes a fix for the second.
**Found in:** `examples/coding-factory/js-pi-durable`, software factory Step 2, prototype P3

## Summary

With `@sentry/cloudflare` 11.23.0, Alchemy 2.0.0-beta.88 (`Cloudflare.Website.EffectUI` with a custom `main`) builds the Worker through Vite and runs the project's `vite.config.ts`, so `sentryCloudflareVitePlugin()` from `@sentry/cloudflare/vite` runs. Its build-time instrumentation works: `Harness.open()` from `@earendil-works/pi-durable` and pi-ai's `stream`/`complete` get their channels, and `gen_ai.invoke_agent` and `gen_ai.chat` spans arrive in Sentry. Two things fail:

1. **The plugin can't load without `wrangler` installed.** `build/esm/*/vite/wranglerConfig.js` does `import { unstable_readConfig } from "wrangler"` at module scope, and `vite/index.js` imports it through `autoInstrument.js`, even with `autoInstrumentation: false`. `wrangler` is an optional peer dependency, so a project without it fails to load its Vite config: `ERR_MODULE_NOT_FOUND: Cannot find package 'wrangler' imported from .../@sentry/cloudflare/build/esm/prod/vite/wranglerConfig.js`. The cell installs `wrangler` as a dev dependency it never runs.
2. **Auto-instrumentation turns off without a wrangler config.** The build logs `[sentry] No parseable wrangler config found — auto-instrumentation disabled`. So the entry and Durable Object classes aren't wrapped, and the Worker's own Durable Object bindings aren't added to `rpcTracePropagationBindings`. The cell wraps them itself and lists the bindings by hand (`trace-propagation-bindings` in the cell's ledger).

## Ask

- Load `wrangler` lazily, only when a wrangler config is found or `wranglerConfigPath` is set.
- Accept the Worker's entry and Durable Object classes as plugin options, so tools that deploy without a wrangler config (Alchemy, and others that call the Cloudflare API directly) get the same wrapping and binding list.
