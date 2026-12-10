import { createModels, createProvider, type Model, type MutableModels } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";

/** The prototype's one model: cheap, on OpenRouter's Chat Completions route. */
export const PROTO_MODEL_ID = "google/gemini-2.5-flash-lite";

export interface ModelEnv {
  readonly OPENROUTER_API_KEY: string;
  readonly MODEL_BASE_URL: string;
}

/**
 * The OpenRouter provider, pointed at `MODEL_BASE_URL` so the checker can swap in emulate, and
 * with `data_collection: "deny"` on every request, as this repo's rules require.
 */
export function protoModel(env: ModelEnv): Model<"openai-completions"> {
  return {
    id: PROTO_MODEL_ID,
    name: "Gemini 2.5 Flash Lite",
    api: "openai-completions",
    provider: "openrouter",
    baseUrl: env.MODEL_BASE_URL,
    reasoning: false,
    input: ["text"],
    cost: { input: 0.1, output: 0.4, cacheRead: 0.01, cacheWrite: 0.083333 },
    contextWindow: 1_048_576,
    maxTokens: 8_192,
    compat: {
      thinkingFormat: "openrouter",
      sendSessionAffinityHeaders: true,
      openRouterRouting: { data_collection: "deny" },
    },
  };
}

export function protoModels(env: ModelEnv): MutableModels {
  const models = createModels();
  models.setProvider(
    createProvider({
      id: "openrouter",
      name: "OpenRouter",
      baseUrl: env.MODEL_BASE_URL,
      auth: {
        apiKey: {
          name: "OpenRouter",
          resolve: async () => ({ auth: { apiKey: env.OPENROUTER_API_KEY }, source: "OPENROUTER_API_KEY" }),
        },
      },
      models: [protoModel(env)],
      api: openAICompletionsApi(),
    }),
  );
  return models;
}
