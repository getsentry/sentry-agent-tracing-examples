import * as Sentry from "@sentry/node";
import { url } from "./args.ts";

Sentry.init({
  dsn: process.env.SENTRY_DSN,
  tracesSampleRate: 1,
  tracePropagationTargets: [url], // sentry-manual: cli-trace
});
