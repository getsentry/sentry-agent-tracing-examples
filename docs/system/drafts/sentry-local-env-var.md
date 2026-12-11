# To turn on Sentry Local, SDKs still make users set `SENTRY_SPOTLIGHT`, a retired product name

**Target repo:** `getsentry/sentry-docs` (the SDK spec at `develop-docs/sdk/foundations/client/integrations/spotlight.mdx`), then one issue per SDK once the spec change is agreed
**Status:** filed as [getsentry/sentry-docs#21173](https://github.com/getsentry/sentry-docs/issues/21173) on 2026-12-09; the same day BYK asked to park it "until we are sure where to go with `sentry local`". Kept here as a record.
**Versions:** spec on `master` and SDK sources as of 2026-12-09; issue state rechecked 2026-12-11.

## Problem
Spotlight is replaced by `sentry local` (Sentry CLI). The server, the viewer (local.sentry.dev) and the docs say Sentry Local, but every SDK still turns it on with `SENTRY_SPOTLIGHT` and a `spotlight` option. A new user who runs `sentry local` has to learn a second, retired name to configure it. This reopens the choice made in [getsentry/sentry-docs#21105](https://github.com/getsentry/sentry-docs/pull/21105) (merged 2026-12-05): "SDK options, environment variables, and APIs keep the Spotlight name."

## Steps to reproduce
Start an app with `sentry local run`. Per the spec (lines 65-75) it sets `SENTRY_SPOTLIGHT`, plus `NEXT_PUBLIC_SENTRY_SPOTLIGHT` and `VITE_SENTRY_SPOTLIGHT` for browser bundles, and that is the only variable the SDK reads. Applies to every example in this repo: https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples

## Expected
Proposal:
1. SDKs MUST read `SENTRY_LOCAL`, and fall back to `SENTRY_SPOTLIGHT` when it is unset. Same values and parsing (truthy, falsy, or a URL whose path is kept). If both are set and differ, `SENTRY_LOCAL` wins and the SDK SHOULD log one debug line.
2. `sentry local run` sets `SENTRY_LOCAL` and its prefixed forms next to the `*_SENTRY_SPOTLIGHT` ones, for at least one SDK major cycle.
3. Option name is for the SDK owners: a bare `local` is ambiguous, so `sentryLocal` (JS, PHP, Ruby), `sentry_local` (Python) or `SentryLocal` (.NET). `spotlight` stays as a deprecated alias. Renaming only the variable already covers `sentry local run`, the path the spec calls preferred.
4. `SENTRY_SPOTLIGHT` and `spotlight` go in each SDK's next major after every supported SDK reads `SENTRY_LOCAL`.

## Actual
The spec says "SDKs MUST support the `SENTRY_SPOTLIGHT` environment variable", and no SDK reads `SENTRY_LOCAL`.

## Cause
A naming decision in the spec ([`spotlight.mdx`](https://github.com/getsentry/sentry-docs/blob/master/develop-docs/sdk/foundations/client/integrations/spotlight.mdx), lines 8 and 65), not a bug.

## Workaround
None needed: `SENTRY_SPOTLIGHT` works. The cost is the confusing name.

## Who it affects
Every developer who uses `sentry local`. Code that would change (code search of `getsentry/*`, 2026-12-09):

| Repo | Where Spotlight is read today |
| --- | --- |
| `getsentry/toolkit` (Sentry CLI) | sets `SENTRY_SPOTLIGHT` and prefixed forms in `local run` |
| `getsentry/sentry-javascript` | `packages/node/src/utils/spotlight.ts`, `packages/cloudflare/src/options.ts` |
| `getsentry/sentry-python` | `sentry_sdk/spotlight.py` |
| `getsentry/sentry-ruby`, `sentry-php`, `sentry-laravel` | `configuration.rb`, `src/Options.php`, `config/sentry.php` |
| `getsentry/sentry-java`, `sentry-dotnet`, `sentry-cocoa`, `sentry-dart` | Spotlight integration or transport in each |
| `getsentry/sentry-go`, `sentry-rust` | no Spotlight support; could add `SENTRY_LOCAL` directly |
| `getsentry/sentry-docs` | the SDK spec, plus the `spotlight` option pages |
