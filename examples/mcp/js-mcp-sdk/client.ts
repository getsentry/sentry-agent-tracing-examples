import { createHash, randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { createMCPClient } from "@ai-sdk/mcp";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import * as Sentry from "@sentry/node"; // sentry-manual: cli-trace, conversation-id, flush-on-exit
import { stepCountIs, tool, ToolLoopAgent } from "ai";
import { z } from "zod";

const agentId = "order-tracker";
const scenario = process.argv[2];
const url = process.env.MCP_URL!;
const failure = scenario === "tool-failure";
const lookupKey = failure ? "demo-missing-4P2" : "demo-known-7R4";
const calls = failure ? ["getOrder"] : ["getOrder", "trackPackage"];
const openrouter = createOpenRouter({
  baseURL: process.env.MODEL_BASE_URL ?? "https://openrouter.ai/api/v1",
  apiKey: process.env.OPENROUTER_API_KEY,
  extraBody: { provider: { data_collection: "deny" } },
});

function isToolError(output: unknown) {
  return typeof output === "object" && output !== null && "isError" in output && output.isError === true;
}

async function run() {
  const conversationId = randomUUID();
  Sentry.setConversationId(conversationId); // sentry-manual: conversation-id
  const client = await createMCPClient({
    transport: { type: "http", url },
    protocolVersionDiscovery: false, // MCP SDK v1 uses the initialize handshake.
  });
  try {
    // The store supplies the customer's key. Keep it out of the model's prompt and tools.
    function lookup(name: string, description: string) {
      return tool({
        description,
        inputSchema: z.object({}),
        execute: () => client.callTool({ name, arguments: { lookupKey } }),
      });
    }
    const tools = {
      getOrder: lookup("getOrder", "Find the customer's order and check the shipping status."),
      trackPackage: lookup("trackPackage", "Find the current location of the customer's shipment."),
    };
    const agent = new ToolLoopAgent({
      id: agentId,
      telemetry: { functionId: agentId }, // sentry-manual: function-id
      instructions: "Call getOrder first. If it succeeds, call trackPackage and report the location. Otherwise say the order was not found.",
      model: openrouter(process.env.OPENROUTER_MODEL ?? "anthropic/claude-haiku-5.5"),
      maxRetries: 0,
      tools,
      stopWhen: stepCountIs(3),
      prepareStep: ({ stepNumber, steps }) => {
        if (stepNumber === 0) return { activeTools: ["getOrder"], toolChoice: { type: "tool", toolName: "getOrder" } };
        if (stepNumber === 1 && !isToolError(steps[0].toolResults[0]?.output)) {
          return { activeTools: ["trackPackage"], toolChoice: { type: "tool", toolName: "trackPackage" } };
        }
        return { toolChoice: "none" };
      },
    });
    const prompt = "Where is my package? If you cannot find the order, tell me.";
    const result = await agent.generate({ prompt });
    const results = result.steps.flatMap((step) => step.toolResults);
    if (results.length !== calls.length || !result.text.trim()) {
      throw new Error(`Expected ${calls.length} completed tool calls and an answer`);
    }
    for (const [index, { toolName, output }] of results.entries()) {
      if (toolName !== calls[index] || isToolError(output) !== failure) {
        throw new Error(`Unexpected ${toolName} result in ${scenario}`);
      }
    }
    if (!failure && !/Toronto/i.test(result.text)) throw new Error("Answer did not include the package location");
    console.log(result.text);
    if (process.env.CHECKER_EVIDENCE_FILE) {
      const hash = (text: string) => createHash("sha256").update(text).digest("hex");
      const tools = results.map(({ toolName, output }) => ({ name: toolName, failed: isToolError(output) }));
      const turn = { kind: "turn", tools, prompt: hash(prompt), reply: hash(result.text), id: conversationId };
      appendFileSync(process.env.CHECKER_EVIDENCE_FILE, `${JSON.stringify(turn)}\n`);
    }
  } finally {
    await client.close();
  }
}

try {
  await Sentry.startSpan({ op: "cli", name: `${agentId} ${scenario}` }, run); // sentry-manual: cli-trace
} finally {
  await Sentry.close(5000); // sentry-manual: flush-on-exit
}
