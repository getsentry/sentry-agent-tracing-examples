import { randomUUID } from "node:crypto";
import { createMCPClient } from "@ai-sdk/mcp";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import * as Sentry from "@sentry/node"; // sentry-manual: cli-trace, conversation-id, flush-on-exit
import { stepCountIs, ToolLoopAgent } from "ai";

const [, , scenario, url] = process.argv;
if (scenario !== "call-tools" && scenario !== "tool-failure") {
  throw new Error("Choose call-tools or tool-failure and supply a local MCP server URL.");
}
if (!url || !/^http:\/\/127\.0\.0\.1:\d+\//.test(url)) {
  throw new Error("Expected a local Streamable HTTP URL like http://127.0.0.1:3000/mcp");
}

const failure = scenario === "tool-failure";
const calls = failure ? ["getOrder"] : ["getOrder", "trackPackage"];
const openrouter = createOpenRouter({
  baseURL: process.env.MODEL_BASE_URL ?? "https://openrouter.ai/api/v1",
  apiKey: process.env.OPENROUTER_API_KEY,
  extraBody: { provider: { data_collection: "deny" } },
});

async function run() {
  Sentry.setConversationId(randomUUID()); // sentry-manual: conversation-id
  const client = await createMCPClient({ transport: { type: "http", url } });
  try {
    const available = await client.tools();
    const tools = Object.fromEntries(
      calls.map((name) => {
        if (!available[name]) throw new Error(`Server did not advertise ${name}`);
        return [name, available[name]];
      }),
    );
    const agent = new ToolLoopAgent({
      id: "order-tracker",
      model: openrouter(process.env.OPENROUTER_MODEL ?? "anthropic/claude-haiku-5.5"),
      maxRetries: 0,
      tools,
      stopWhen: stepCountIs(calls.length + 1),
      prepareStep: ({ stepNumber }) => ({
        toolChoice: calls[stepNumber] ? { type: "tool", toolName: calls[stepNumber] } : "none",
      }),
    });
    const result = await agent.generate({
      prompt: failure
        ? "Look up order 0000. If the order is missing, tell me."
        : "Look up order 1042 and track its package using the returned tracking ID. Where is it?",
    });
    const results = result.steps.flatMap((step) => step.toolResults);
    if (results.length !== calls.length || !result.text.trim()) {
      throw new Error(`Expected ${calls.length} completed tool calls and an answer`);
    }
    for (const [index, { toolName, output }] of results.entries()) {
      const isError = typeof output === "object" && output !== null && "isError" in output && output.isError === true;
      if (toolName !== calls[index] || isError !== failure) {
        throw new Error(`Unexpected ${toolName} result in ${scenario}`);
      }
    }
    console.log(result.text);
  } finally {
    await client.close();
  }
}

try {
  await Sentry.startSpan({ op: "cli", name: `order-tracker ${scenario}` }, run); // sentry-manual: cli-trace
} finally {
  await Sentry.close(5000); // sentry-manual: flush-on-exit
}
