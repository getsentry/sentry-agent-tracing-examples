import * as Sentry from "@sentry/node";

Sentry.init({
  dsn: process.env.SENTRY_DSN,
  tracesSampleRate: 1,
  // sentry-manual: agent-name
  integrations: [
    Sentry.vercelAIIntegration({
      onSpanStart(span) {
        span.setAttribute("gen_ai.agent.name", process.env.MEETUP_DESK ?? "event-planner");
      },
    }),
  ],
});
