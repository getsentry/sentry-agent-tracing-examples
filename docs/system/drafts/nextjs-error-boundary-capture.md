# Errors caught by a Next.js App Router `error.tsx` boundary never reach Sentry

**Target repo:** `getsentry/sentry-javascript`
**Status:** draft (do not file without repo owner approval)
**Versions:** `@sentry/nextjs` 11.24.0 with Next.js 16.5.1 and React 19.3.1. Nothing in `@sentry/nextjs` 11.27.0 (latest) handles it. Checked 2026-12-11.

## Problem
When a client component throws while rendering and a route's `app/error.tsx` catches it, the user sees the error page but Sentry gets no event. The app has to call `Sentry.captureException(error)` in a `useEffect` inside every `error.tsx`, and an app that forgets loses those errors without any sign. This is tracked as one item of the broader [#25776](https://github.com/getsentry/sentry-javascript/issues/25776) (build-time auto-wrapping, which lists "`global-error.tsx` / `error.tsx` error capture"); this report could be a comment there instead of a new issue.

## Steps to reproduce
```tsx
// instrumentation-client.ts
import * as Sentry from "@sentry/nextjs";
Sentry.init({ dsn: process.env.NEXT_PUBLIC_SENTRY_DSN, tracesSampleRate: 1 });

// app/boom/page.tsx
"use client";
export default function Page() { throw new Error("render failed"); }

// app/error.tsx
"use client";
export default function Error({ reset }: { reset: () => void }) {
  return <button onClick={reset}>Try again</button>;
}
```
Run `next build && next start` and open `/boom`. Example in this repo: https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/chat/js-ai-sdk

## Expected
One Sentry error event for `Error: render failed`, unhandled or with a mechanism that names the boundary, in the page's trace.

## Actual
No event. The only trace is a `console.error` line in the browser.

## Cause
In production, Next.js passes errors caught by a user's `error.tsx` to its [`onCaughtError`](https://github.com/vercel/next.js/blob/v16.5.1/packages/next/src/client/react-client-callbacks/error-boundary-callbacks.ts#L20) root option, which only calls `console.error` ([line 128](https://github.com/vercel/next.js/blob/v16.5.1/packages/next/src/client/react-client-callbacks/error-boundary-callbacks.ts#L128)). Only the built-in boundaries go on to `reportGlobalError`, which Sentry's global handler sees. `@sentry/react` has `reactErrorHandler` for `onCaughtError`, but Next.js creates the React root itself, and `@sentry/nextjs` has no code for caught errors.

## Workaround
```tsx
useEffect(() => { Sentry.captureException(error); }, [error]);
```
in every `error.tsx`, with `error` taken from the props.

## Who it affects
Every App Router app that has an `error.tsx`, which most production apps do. Every client render error that such a boundary catches is lost unless the app reports it itself.
