# A client render failure reaches the Next.js boundary without an event

> **Drop** · [Replace manual wrapping with build-time auto-wrapping on one shared rewriter](https://github.com/getsentry/sentry-javascript/issues/25776).
> Skip this comment. The existing issue already covers the behavior. Keep the reproduction for regression testing.

---

In a production App Router build, clicking **Break** rendered the custom error boundary and logged the render error. Sentry received zero error events. Adding `captureException(error)` in the boundary’s effect produced one event on the same click.

Both SDK flushes succeeded. This gives the auto-wrapping change a regression case for client errors caught after hydration.

<details>
<summary>Reproduce locally</summary>

Start [Sentry Local](https://cli.sentry.dev/commands/local/) in one terminal. Use a free port.

```sh
sentry local serve --host 127.0.0.1 --port 8969 --format json --attributes
```

In a second terminal, use a local DSN so the SDK sends only to this receiver.

```sh
unset SENTRY_SPOTLIGHT
export SENTRY_DSN=http://public@127.0.0.1:8969/1
export NEXT_PUBLIC_SENTRY_DSN="$SENTRY_DSN"
```

Use `@sentry/nextjs` 11.24.0, Next.js 16.5.1 and React 19.3.1. In an App Router project, split this sample at the file comments.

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

Run `npx next build && npx next start`, visit `/boom` and click **Break**. Replace the boundary with the version below, rebuild and repeat. Count error events for `render failed` only.

```tsx
"use client";
import * as Sentry from "@sentry/nextjs";
import { useEffect } from "react";
export default function Boundary({ error, reset }: { error: Error; reset: () => void }) {
  useEffect(() => { Sentry.captureException(error); }, [error]);
  return <button onClick={reset}>Try again</button>;
}
```

</details>
