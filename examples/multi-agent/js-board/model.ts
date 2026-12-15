import { createOpenRouter } from "@openrouter/ai-sdk-provider";

const openrouter = createOpenRouter({
  baseURL: process.env.MODEL_BASE_URL ?? "https://openrouter.ai/api/v1",
  apiKey: process.env.OPENROUTER_API_KEY,
  extraBody: { provider: { data_collection: "deny" } },
});

export const model = openrouter("anthropic/claude-haiku-5.5");
