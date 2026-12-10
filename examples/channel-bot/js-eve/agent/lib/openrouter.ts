import { createOpenRouter } from "@openrouter/ai-sdk-provider";

// MODEL_BASE_URL lets the checker point every model call at emulate, or at its
// recording pass-through in live mode.
const openrouter = createOpenRouter({
  baseURL: process.env.MODEL_BASE_URL || "https://openrouter.ai/api/v1",
  apiKey: process.env.OPENROUTER_API_KEY,
});

/** An OpenRouter chat model that asks every provider not to keep the request. */
export function openrouterChat(modelId: string) {
  return openrouter.chat(modelId, {
    provider: { data_collection: "deny" },
    usage: { include: true },
  });
}
