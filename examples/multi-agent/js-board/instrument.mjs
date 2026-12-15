import * as Sentry from "@sentry/node";

Sentry.init({
  dsn: process.env.SENTRY_DSN,
  tracesSampleRate: 1,
  // sentry-manual: agent-name, tool-error-type
  integrations: [
    Sentry.vercelAIIntegration({
      onSpanStart(span) {
        span.setAttribute("gen_ai.agent.name", process.env.MEETUP_DESK ?? "event-planner");
      },
      onSpanEnd(span, _call, { response }) {
        const output = response?.output;
        if (output?.type === "tool-error") span.setAttribute("error.type", output.error.name ?? "Error");
      },
    }),
  ],
});
