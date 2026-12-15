import * as Sentry from "@sentry/node";

Sentry.init({
  dsn: process.env.SENTRY_DSN,
  tracesSampleRate: 1,
  dataCollection: { httpBodies: [], mcp: { inputs: false, outputs: true } }, // sentry-manual: private-lookup
  tracePropagationTargets: process.env.MCP_URL ? [process.env.MCP_URL] : [], // sentry-manual: cli-trace
  // sentry-manual: mcp-tool-error
  integrations: [
    Sentry.vercelAIIntegration({
      recordInputs: ({ type }) => type !== "executeTool", // sentry-manual: private-lookup
      onSpanEnd(span, call, { response }) {
        // AI SDK wraps the MCP result in a successful tool result even for isError.
        if (call.type === "executeTool" && response?.output?.output?.isError === true) {
          span.setStatus({ code: 2 });
          span.setAttribute("error.type", "tool_error");
        }
      },
    }),
  ],
});
