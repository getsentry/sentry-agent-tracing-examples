import * as Sentry from "@sentry/node";
import { url } from "./args.ts";

Sentry.init({
  dsn: process.env.SENTRY_DSN,
  tracesSampleRate: 1,
  tracePropagationTargets: [url], // sentry-manual: cli-trace
  // sentry-manual: mcp-tool-error
  integrations: [
    Sentry.vercelAIIntegration({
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
