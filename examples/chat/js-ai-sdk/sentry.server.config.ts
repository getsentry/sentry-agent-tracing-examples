import * as Sentry from "@sentry/nextjs";
import { currentTenant } from "lib/tenant";

Sentry.init({
  dsn: process.env.SENTRY_DSN || process.env.NEXT_PUBLIC_SENTRY_DSN,
  tracesSampleRate: 1.0,
  // sentry-manual: per-customer-opt-out
  integrations: [
    Sentry.vercelAIIntegration({
      recordInputs: () => !currentTenant().zdr,
      recordOutputs: () => !currentTenant().zdr,
      onSpanStart: (span) => {
        span.setAttribute("tenant.id", currentTenant().id);
      },
    }),
  ],
  // sentry-manual-end
});
