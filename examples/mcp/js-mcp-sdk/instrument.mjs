import * as Sentry from "@sentry/node";

Sentry.init({
  dsn: process.env.SENTRY_DSN,
  tracesSampleRate: 1,
  dataCollection: { httpBodies: [], mcp: { inputs: false, outputs: true } }, // sentry-manual: private-lookup
  tracePropagationTargets: process.env.MCP_URL ? [process.env.MCP_URL] : [], // sentry-manual: cli-trace
  // sentry-manual: private-lookup
  integrations: [Sentry.vercelAIIntegration({ recordInputs: ({ type }) => type !== "executeTool" })],
});
