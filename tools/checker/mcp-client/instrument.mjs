import * as Sentry from "@sentry/node";

Sentry.init({
  dsn: process.env.SENTRY_DSN,
  tracesSampleRate: 1,
  tracePropagationTargets: process.argv[3] ? [process.argv[3]] : [], // sentry-manual: cli-trace
});
