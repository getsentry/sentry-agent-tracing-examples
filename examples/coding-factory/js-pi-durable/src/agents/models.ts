// The model each agent runs on, all through OpenRouter (PRD 7.3): a cheap model triages, a
// strong one fixes, and a model from another maker reviews the fix, so the reviewer doesn't
// share the fixer's blind spots. Prices are OpenRouter's, in dollars per million tokens, and
// are what pi-ai's cost estimate (and so the ticket's spend) is computed from.
import type { Model } from "@earendil-works/pi-ai";
// Import the model registry directly so Worker bundles initialize it before the first agent runs.
import { createModels, createProvider, type MutableModels } from "@earendil-works/pi-ai/models";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import type { AgentRole } from "../core/factory-types.ts";

export interface ModelEnv {
  readonly OPENROUTER_API_KEY?: string;
  readonly MODEL_BASE_URL?: string;
}

interface ModelSpec {
  readonly id: string;
  readonly name: string;
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly maxTokens: number;
}

const MODEL_BY_ROLE: Record<AgentRole, ModelSpec> = {
  triager: { id: "anthropic/claude-haiku-5.5", name: "Claude Haiku 5.5", input: 0.1, output: 0.5, cacheRead: 0.01, maxTokens: 8_192 },
  fixer: { id: "anthropic/claude-sonnet-5.5", name: "Claude Sonnet 5.5", input: 2, output: 10, cacheRead: 0.2, maxTokens: 16_384 },
  reviewer: { id: "openai/gpt-6.2-sol", name: "GPT-6.2 Sol", input: 2, output: 10, cacheRead: 0.2, maxTokens: 16_384 },
};

const DEFAULT_MODEL_BASE_URL = "https://openrouter.ai/api/v1";

/** The role's model on OpenRouter, with `data_collection: "deny"` on every request. */
export function modelOf(role: AgentRole, env: ModelEnv): Model<"openai-completions"> {
  const spec = MODEL_BY_ROLE[role];
  return {
    id: spec.id,
    name: spec.name,
    api: "openai-completions",
    provider: "openrouter",
    baseUrl: env.MODEL_BASE_URL || DEFAULT_MODEL_BASE_URL,
    reasoning: false,
    input: ["text"],
    cost: { input: spec.input, output: spec.output, cacheRead: spec.cacheRead, cacheWrite: spec.input },
    contextWindow: 200_000,
    maxTokens: spec.maxTokens,
    compat: {
      thinkingFormat: "openrouter",
      sendSessionAffinityHeaders: true,
      openRouterRouting: { data_collection: "deny" },
    },
  };
}

/** pi-ai's model catalog for one agent: OpenRouter with the role's model. */
export function modelsOf(role: AgentRole, env: ModelEnv): MutableModels {
  const models = createModels();
  models.setProvider(
    createProvider({
      id: "openrouter",
      name: "OpenRouter",
      baseUrl: env.MODEL_BASE_URL || DEFAULT_MODEL_BASE_URL,
      auth: {
        apiKey: {
          name: "OpenRouter",
          resolve: async () => {
            if (!env.OPENROUTER_API_KEY) throw new Error("OPENROUTER_API_KEY is not set for this stage");
            return { auth: { apiKey: env.OPENROUTER_API_KEY }, source: "OPENROUTER_API_KEY" };
          },
        },
      },
      models: [modelOf(role, env)],
      api: openAICompletionsApi(),
    }),
  );
  return models;
}
