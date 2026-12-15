// pi-ai estimates spend from dollars per million tokens. OpenRouter and the native
// APIs have different cache prices, even for the same model.
import type { Model } from "@earendil-works/pi-ai";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import { createModels, createProvider } from "@earendil-works/pi-ai/models";

import { DEFAULT_MODEL_BASE_URL } from "../core/factory-env.ts";
import type { AgentRole, ModelRoute } from "../core/factory-types.ts";
import { nonEmpty, hasText } from "../core/text.ts";

export interface ModelEnv {
  readonly FACTORY_MODEL_ROUTE?: ModelRoute;
  readonly ANTHROPIC_API_KEY?: string;
  readonly OPENAI_API_KEY?: string;
  readonly OPENROUTER_API_KEY?: string;
  readonly MODEL_BASE_URL?: string;
}

const MODEL_BY_ROLE = {
  triager: {
    name: "Claude Haiku 5.5",
    direct: "claude-haiku-5-5",
    openrouter: "anthropic/claude-haiku-5.5",
  },
  fixer: {
    name: "Claude Sonnet 5.5",
    direct: "claude-sonnet-5-5",
    openrouter: "anthropic/claude-sonnet-5.5",
  },
  reviewer: {
    name: "GPT-6.2 Sol",
    direct: "gpt-6.2-sol",
    openrouter: "openai/gpt-6.2-sol",
  },
};

type FactoryModel = Model<
  "openai-completions" | "anthropic-messages" | "openai-responses"
>;

const modelOf = (role: AgentRole, env: ModelEnv): FactoryModel => {
  const spec = MODEL_BY_ROLE[role];
  const common = {
    name: spec.name,
    input: ["text"],
    contextWindow: 200_000,
    maxTokens: role === "triager" ? 8192 : 16_384,
  } satisfies Partial<FactoryModel>;
  switch (env.FACTORY_MODEL_ROUTE ?? "openrouter") {
    case "openrouter": {
      return {
        ...common,
        id: spec.openrouter,
        provider: "openrouter",
        api: "openai-completions",
        baseUrl: nonEmpty(env.MODEL_BASE_URL) ?? DEFAULT_MODEL_BASE_URL,
        reasoning: false,
        cost:
          role === "triager"
            ? { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.1 }
            : { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2 },
        compat: {
          thinkingFormat: "openrouter",
          sendSessionAffinityHeaders: true,
          openRouterRouting: { data_collection: "deny" },
        },
      };
    }
    case "direct": {
      if (role === "reviewer") {
        return {
          ...common,
          id: spec.direct,
          provider: "openai",
          api: "openai-responses",
          baseUrl: "https://api.openai.com/v1",
          reasoning: true,
          // Sol rejects reasoning effort "none".
          thinkingLevelMap: { off: null },
          cost: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
        };
      }
      return {
        ...common,
        id: spec.direct,
        provider: "anthropic",
        api: "anthropic-messages",
        baseUrl: "https://api.anthropic.com",
        reasoning: false,
        cost:
          role === "triager"
            ? {
                input: 0.1,
                output: 0.5,
                cacheRead: 0.01,
                cacheWrite: 0.125,
                tiers: [
                  {
                    inputTokensAbove: 100_000,
                    input: 0.5,
                    output: 2.5,
                    cacheRead: 0.05,
                    cacheWrite: 0.625,
                  },
                ],
              }
            : { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
      };
    }
    default: {
      throw new Error("Unexpected model route");
    }
  }
};

/** Only the selected provider is registered. A failed request cannot bill a different account. */
export const agentModels = (role: AgentRole, env: ModelEnv) => {
  const model = modelOf(role, env);
  const [source, api] = (
    {
      "anthropic-messages": ["ANTHROPIC_API_KEY", anthropicMessagesApi],
      "openai-responses": ["OPENAI_API_KEY", openAIResponsesApi],
      "openai-completions": ["OPENROUTER_API_KEY", openAICompletionsApi],
    } as const
  )[model.api];
  const models = createModels();
  models.setProvider(
    createProvider({
      id: model.provider,
      baseUrl: model.baseUrl,
      models: [model],
      api: api(),
      auth: {
        apiKey: {
          name: model.provider,
          resolve: () => {
            const apiKey = env[source]?.trim();
            if (!hasText(apiKey)) {
              throw new Error(`${source} is not set for this stage`);
            }
            return Promise.resolve({ auth: { apiKey }, source });
          },
        },
      },
    })
  );
  return { model, models };
};
