import * as Sentry from "@sentry/nextjs";
import { DEMO_USER } from "lib/demo-user";

Sentry.init({
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
  tracesSampleRate: 1.0,
});

Sentry.setUser(DEMO_USER); // sentry-manual: demo-user

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
