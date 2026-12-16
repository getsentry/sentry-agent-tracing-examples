/** The agents that answer customer emails, one per team. */

import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { tool, ToolLoopAgent } from "ai";
import { z } from "zod";

const openrouter = createOpenRouter({
  baseURL: process.env.MODEL_BASE_URL ?? "https://openrouter.ai/api/v1",
  apiKey: process.env.OPENROUTER_API_KEY,
  extraBody: { provider: { data_collection: "deny" } },
});
const model = openrouter(process.env.OPENROUTER_MODEL ?? "anthropic/claude-haiku-5.5");

const orders: Record<string, { item: string; charges: string[] }> = {
  "1042": { item: "Acme Mug", charges: ["$18.00 on Dec 1", "$18.00 on Dec 1"] },
};

const getOrder = tool({
  description: "Look up an order's item and charges by its number.",
  inputSchema: z.object({ orderId: z.string() }),
  execute: async ({ orderId }) => orders[orderId] ?? "There is no such order.",
});

const billingId = "billing-agent";
const technicalId = "technical-agent";

export const agents = {
  billing: new ToolLoopAgent({
    id: billingId,
    telemetry: { functionId: billingId }, // sentry-manual: function-id
    model,
    maxRetries: 0,
    instructions:
      "You answer billing emails for the Acme Store. Look up the order first. Refunds take five days. Reply in two sentences.",
    tools: { getOrder },
  }),
  technical: new ToolLoopAgent({
    id: technicalId,
    telemetry: { functionId: technicalId }, // sentry-manual: function-id
    model,
    maxRetries: 0,
    instructions: "You answer website and account problems for the Acme Store. Reply in two sentences.",
  }),
};
