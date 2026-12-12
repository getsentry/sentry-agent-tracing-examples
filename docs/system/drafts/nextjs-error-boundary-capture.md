# Comment for #25776: evidence for the `error.tsx` item

**Target repo:** `getsentry/sentry-javascript`
**Status:** draft comment for getsentry/sentry-javascript#25776, do not post without repo owner approval
**Kind:** feature request
**Versions:** `@sentry/nextjs` 11.24.0 with Next.js 16.5.1 and React 19.3.1. Nothing in `@sentry/nextjs` 11.27.0 (latest) handles it. Checked 2026-12-11.

## Problem
[#25776](https://github.com/getsentry/sentry-javascript/issues/25776) (build-time auto-wrapping) lists "`global-error.tsx` / `error.tsx` error capture" under `@sentry/nextjs`. This comment adds evidence for why that item matters: today a client render error caught by an app's own `error.tsx` sends nothing to Sentry, and no warning tells the app to add `captureException` by hand.

## Steps to reproduce
```tsx
// instrumentation-client.ts
import * as Sentry from "@sentry/nextjs";
Sentry.init({ dsn: process.env.NEXT_PUBLIC_SENTRY_DSN, tracesSampleRate: 1 });

// app/boom/page.tsx
"use client";
import { useState } from "react";
export default function Page() {
  const [broken, setBroken] = useState(false);
  if (broken) throw new Error("render failed");
  return <button onClick={() => setBroken(true)}>Break</button>;
}

// app/error.tsx
"use client";
export default function Error({ reset }: { reset: () => void }) {
  return <button onClick={reset}>Try again</button>;
}
```
Run `next build && next start`, open `/boom`, click **Break**. The page renders and hydrates normally; the throw happens on the client afterwards, so the build's prerender is not affected.

## Expected
One Sentry error event for `Error: render failed`, with a mechanism that names the boundary, in the page's trace.

## Actual
The error page shows. No Sentry event. The only trace is a `console.error` line in the browser.

## Cause
In production, Next.js passes errors caught by a user's `error.tsx` to its [`onCaughtError`](https://github.com/vercel/next.js/blob/v16.5.1/packages/next/src/client/react-client-callbacks/error-boundary-callbacks.ts#L20) root option, which only calls `console.error` ([line 128](https://github.com/vercel/next.js/blob/v16.5.1/packages/next/src/client/react-client-callbacks/error-boundary-callbacks.ts#L128)). Only errors caught by Next.js's built-in boundaries reach `reportGlobalError` ([line 154](https://github.com/vercel/next.js/blob/v16.5.1/packages/next/src/client/react-client-callbacks/error-boundary-callbacks.ts#L154)), which Sentry's global handler sees. `@sentry/react` has `reactErrorHandler` for `onCaughtError`, but Next.js creates the React root itself, so the app can't pass it. `@sentry/nextjs` has no code for caught errors (no `onCaughtError` reference in the 11.24.0 build).

## Workaround
In every `error.tsx`, take `error` from the props and add:
```tsx
useEffect(() => { Sentry.captureException(error); }, [error]);
```

## Who it affects
Every App Router app that has an `error.tsx` and has not added the line above. Every client render error such a boundary catches is lost. Example app with the workaround in place: https://github.com/getsentry/sentry-agent-tracing-examples/tree/main/examples/chat/js-ai-sdk
