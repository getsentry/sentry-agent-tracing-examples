import * as Sentry from "@sentry/node";
import { defineInstrumentation } from "eve/instrumentation";

// eve loads this file at server startup. The provider's setup runs Sentry.init,
// and its turn and model handlers set the eve session id (one per Slack
// thread) as the Sentry conversation id. In production, eve gives Sentry the
// prompts and replies of public channels only.
export default defineInstrumentation(
  Sentry.eveInstrumentation({
    dsn: process.env.SENTRY_DSN,
    tracesSampleRate: 1.0,
    // Slack's webhook body carries the message text of DMs and private
    // channels, and the SDK records request bodies on the http.server span.
    dataCollection: { httpBodies: [] }, // sentry-manual: no-request-bodies
  }),
);
