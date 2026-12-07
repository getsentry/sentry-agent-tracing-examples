# Draft upstream issue: Automatic capture in Next.js App Router `error.tsx` boundaries

**Target repo:** `getsentry/sentry-javascript`
**Status:** draft (do not file without repo owner approval)

## Summary

In `@sentry/nextjs` 11.23.0, Next.js App Router `app/global-error.tsx` is part of the wizard baseline, while route-level `app/error.tsx` boundaries intercept React render errors before they reach global handlers or `onRequestError`, requiring apps to call `Sentry.captureException(error)` manually inside `useEffect`.
