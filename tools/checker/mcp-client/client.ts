import { appendFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { createMCPClient } from "@ai-sdk/mcp";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import * as Sentry from "@sentry/node"; // sentry-manual: cli-trace, conversation-id, flush-on-exit
import { stepCountIs, ToolLoopAgent } from "ai";
import { scenario, url } from "./args.ts";

const failure = scenario === "tool-failure";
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
  const conversation = randomUUID();
  Sentry.setConversationId(conversation); // sentry-manual: conversation-id
  const client = await createMCPClient({ transport: { type: "http", url } });
  try {
    const available = await client.tools();
    const tools = Object.fromEntries(
      calls.map((name) => {
        const tool = available[name];
        if (!tool) throw new Error(`Server did not advertise ${name}`);
        return [name, tool];
      }),
    );
    const agent = new ToolLoopAgent({
      id: "order-tracker",
      telemetry: { functionId: "order-tracker" }, // sentry-manual: function-id
      model: openrouter(process.env.OPENROUTER_MODEL ?? "anthropic/claude-haiku-5.5"),
      maxRetries: 0,
      tools,
      stopWhen: stepCountIs(calls.length + 1),
      prepareStep: ({ stepNumber }) => ({
        activeTools: calls[stepNumber] ? [calls[stepNumber]] : [],
        toolChoice: calls[stepNumber] ? { type: "tool", toolName: calls[stepNumber] } : "none",
      }),
    });
    const prompt = failure
      ? "Look up order 0000. If the order is missing, tell me."
      : "Look up order 1042 and track its package using the returned tracking ID. Where is it?";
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
    if (!failure && !/Toronto/i.test(result.text)) throw new Error("The answer omitted the package location");
    const file = process.env.CHECKER_EVIDENCE_FILE;
    if (file) {
      const digest = (text: string) => createHash("sha256").update(text).digest("hex");
      const record = {
        kind: "turn", id: conversation, prompt: digest(prompt), reply: digest(result.text),
        tools: results.map((r) => ({ name: r.toolName, failed: isToolError(r.output) })),
      };
      appendFileSync(file, JSON.stringify(record) + "\n");
    } else {
      console.log(result.text);
    }
  } finally {
    await client.close();
  }
}

try {
  await Sentry.startSpan({ op: "cli", name: `order-tracker ${scenario}` }, run); // sentry-manual: cli-trace
} finally {
  await Sentry.close(5000); // sentry-manual: flush-on-exit
}
