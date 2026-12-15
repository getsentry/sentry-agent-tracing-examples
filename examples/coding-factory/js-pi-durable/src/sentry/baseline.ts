import type { CloudflareOptions } from "@sentry/cloudflare";

/** Returns the baseline Sentry Cloudflare options with tracing enabled; logs are enabled by default in v11. */
export const createSentryBaselineOptions = (env: {
  readonly SENTRY_DSN?: string;
}): CloudflareOptions => ({
  dsn: env.SENTRY_DSN,
  tracesSampleRate: 1,
});
