// Flue's built-in `openrouter/…` provider always calls https://openrouter.ai.
// This registers the same catalog under the same id, pointed at
// MODEL_BASE_URL, and asks OpenRouter not to store prompts.
import { createProvider } from '@earendil-works/pi-ai';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { openrouterProvider } from '@earendil-works/pi-ai/providers/openrouter';
import { setProvider } from '@flue/runtime';

const baseUrl = process.env.MODEL_BASE_URL || 'https://openrouter.ai/api/v1';
const builtin = openrouterProvider();

setProvider(
	createProvider({
		id: builtin.id,
		name: builtin.name,
		auth: builtin.auth,
		// Only the Chat Completions models: they all live under one base URL.
		models: builtin
			.getModels()
			.filter((model) => model.api === 'openai-completions')
			.map((model) => ({
				...model,
				baseUrl,
				compat: {
					...model.compat,
					openRouterRouting: { data_collection: 'deny' },
				},
			})),
		api: openAICompletionsApi(),
	}),
);
