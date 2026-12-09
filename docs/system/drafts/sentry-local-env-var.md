# Draft upstream proposal: name the SDK setting after Sentry Local, keep `SENTRY_SPOTLIGHT` as an alias

**Target repo:** `getsentry/sentry-docs` (the SDK spec at `develop-docs/sdk/foundations/client/integrations/spotlight.mdx`), then one issue per SDK once the spec change is agreed
**Status:** filed as getsentry/sentry-docs#21173 (2026-12-09)
**Reopens:** getsentry/sentry-docs#21105 (merged 2026-12-05, reviewed by BYK, MathurAditya724 and dingsdax), which chose to keep the Spotlight name: "SDK options, environment variables, and APIs keep the Spotlight name."

## Summary

Spotlight is deprecated in favor of `sentry local` (Sentry CLI). The server, the viewer (local.sentry.dev) and the docs all say Sentry Local now, but every SDK still turns it on with `SENTRY_SPOTLIGHT` and a `spotlight` option. A new user who runs `sentry local` has to learn a second, retired product name to configure it, and the SDK docs describe the option as "Send a copy of every event to Sentry Local (Spotlight)".

Proposal: SDKs read **`SENTRY_LOCAL`** first and fall back to `SENTRY_SPOTLIGHT`, with the same values and parsing rules. `sentry local run` sets both. Nothing breaks, and the old name can be removed in a later major version.

## Proposed spec change

1. **Environment variable.** SDKs MUST read `SENTRY_LOCAL`. If it is unset, they MUST read `SENTRY_SPOTLIGHT`. Same values as today: truthy, falsy, or a URL whose path MUST be kept. If both are set and differ, `SENTRY_LOCAL` wins, and the SDK SHOULD log one debug line.
2. **Browser prefixes.** `sentry local run` also sets `NEXT_PUBLIC_SENTRY_LOCAL`, `VITE_SENTRY_LOCAL` and the other prefixed forms, next to the `*_SENTRY_SPOTLIGHT` ones it sets today.
3. **Option name.** Open question for the SDK owners. A bare `local` option is ambiguous in most config objects, so something like `sentryLocal` (JS, PHP, Ruby), `sentry_local` (Python) or `SentryLocal` (.NET) is more likely. `spotlight` stays as a deprecated alias with the same semantics. If the option rename is too costly, renaming only the environment variable already covers `sentry local run`, which is the path the spec calls preferred.
4. **CLI.** `sentry local run` injects both variables for at least one SDK major cycle.
5. **Removal.** `SENTRY_SPOTLIGHT` and `spotlight` go in each SDK's next major version after every supported SDK reads `SENTRY_LOCAL`.

## Who would change

Found by code search for `SENTRY_SPOTLIGHT` and `spotlight` in `getsentry/*` on 2026-12-09:

| Repo | Where Spotlight is read today |
| --- | --- |
| `getsentry/toolkit` (Sentry CLI) | sets `SENTRY_SPOTLIGHT` and prefixed forms in `local run` |
| `getsentry/sentry-javascript` | `packages/node/src/utils/spotlight.ts`, `packages/cloudflare/src/options.ts` |
| `getsentry/sentry-python` | `sentry_sdk/spotlight.py` |
| `getsentry/sentry-ruby` | `sentry-ruby/lib/sentry/configuration.rb` |
| `getsentry/sentry-php` | `src/Options.php` |
| `getsentry/sentry-laravel` | `config/sentry.php` (`'spotlight' => env('SENTRY_SPOTLIGHT', false)`) |
| `getsentry/sentry-java` | `sentry-spotlight` module (`SpotlightIntegration.java`) |
| `getsentry/sentry-dotnet` | `SentryOptions.cs`, `SpotlightHttpTransport.cs` |
| `getsentry/sentry-cocoa` | `SentrySpotlightTransport.swift` |
| `getsentry/sentry-dart` | `packages/dart/lib/src/spotlight/` |
| `getsentry/sentry-go`, `getsentry/sentry-rust` | no Spotlight support; they could add `SENTRY_LOCAL` directly |
| `getsentry/sentry-docs` | the SDK spec, plus the `spotlight` option pages for JavaScript, Python, Ruby, Apple and Java |

## Why this came up

The `sentry-agent-tracing-examples` checker is adding a way for a person to watch a check run in local.sentry.dev. Every place that turns this on, in docs or in code, has to say "Spotlight" for a product that now presents itself as Sentry Local.
