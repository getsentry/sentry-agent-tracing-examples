# To turn on Sentry Local, SDKs still make users set `SENTRY_SPOTLIGHT`, a retired product name

**Target repo:** `getsentry/sentry-docs` (the SDK spec), then one issue per SDK once the spec change is agreed
**Status:** filed as getsentry/sentry-docs#21173, parked by maintainer; kept as a record
**Kind:** docs
**Versions:** spec on `master` and SDK sources as of 2026-12-09; issue state rechecked 2026-12-11.

## Problem
Filed as [getsentry/sentry-docs#21173](https://github.com/getsentry/sentry-docs/issues/21173) on 2026-12-09. The same day a maintainer asked to park it "until we are sure where to go with `sentry local`". It is still open with no further activity.

Spotlight is replaced by `sentry local` (Sentry CLI), but every SDK still turns it on with `SENTRY_SPOTLIGHT` and a `spotlight` option. A new user has to learn a second, retired name. [getsentry/sentry-docs#21105](https://github.com/getsentry/sentry-docs/pull/21105) (merged 2026-12-05) chose to keep the Spotlight name for options, variables and APIs.

## Steps to reproduce
Start an app with `sentry local run`. It sets `SENTRY_SPOTLIGHT` (plus `NEXT_PUBLIC_SENTRY_SPOTLIGHT` and `VITE_SENTRY_SPOTLIGHT` for browser bundles), the only variable SDKs read.

## Expected
What the issue proposed: SDKs read `SENTRY_LOCAL` and fall back to `SENTRY_SPOTLIGHT`; `sentry local run` sets both for at least one major cycle; the option rename is left to SDK owners; the old names go in a later major.

## Actual
The current spec requires the existing name: "SDKs MUST support the `SENTRY_SPOTLIGHT` environment variable" ([`spotlight.mdx` lines 65-75](https://github.com/getsentry/sentry-docs/blob/master/develop-docs/sdk/foundations/client/integrations/spotlight.mdx#L65-L75)). No SDK reads `SENTRY_LOCAL`.

## Cause
A naming decision in the spec, not a bug.

## Workaround
None needed: `SENTRY_SPOTLIGHT` works. The cost is the confusing name.

## Who it affects
Every developer who uses `sentry local`. A change would touch the Sentry CLI's `local run`, the spec, and each SDK that reads `SENTRY_SPOTLIGHT` (JavaScript, Python, Ruby, PHP, Laravel, Java, .NET, Cocoa, Dart); the issue lists the files.
