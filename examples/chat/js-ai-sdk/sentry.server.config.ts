import * as Sentry from "@sentry/nextjs";
import { currentTenant, resolveTenant } from "lib/tenant";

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
  // A provider's error message can quote the customer's message, and it reaches Sentry as the
  // error's text and as the failed AI span's status message.
  beforeSend: (event) => {
    if (!currentTenant().zdr) return event;
    for (const exception of event.exception?.values ?? []) exception.value = "[removed]";
    delete event.message;
    delete event.breadcrumbs;
    return event;
  },
  beforeSendSpan: (span) => {
    const tenantId = span.attributes["tenant.id"];
    if (typeof tenantId === "string" && resolveTenant(tenantId).zdr) {
      delete span.attributes["sentry.status.message"];
    }
    return span;
  },
  // sentry-manual-end
});
