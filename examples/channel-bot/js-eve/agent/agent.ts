import { defineAgent } from "eve";
import { openrouterChat } from "./lib/openrouter";

export default defineAgent({
  // A provider instance (rather than a model id string) makes eve talk to
  // OpenRouter directly, bypassing the Vercel AI Gateway — no AI_GATEWAY_API_KEY.
  model: openrouterChat("anthropic/claude-sonnet-5"),
  // Eve resolves context windows from the AI Gateway catalog, which it cannot
  // do for external models; this keeps its compaction thresholds sane.
  modelContextWindowTokens: 200_000,
});
