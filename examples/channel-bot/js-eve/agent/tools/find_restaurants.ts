import * as Sentry from "@sentry/node"; // sentry-manual: meal-logs
import { defineTool } from "eve/tools";
import { z } from "zod";
import { recordsContent } from "../lib/audience";
import { slackUserId } from "../lib/conversation";

const menu = [
  { pattern: /\bramen\b/i, store: "Ramen Koda", dish: "Shoyu ramen" },
  { pattern: /\btacos?\b/i, store: "Taqueria Norte", dish: "Black bean tacos" },
  { pattern: /\bsalads?\b/i, store: "Greenhouse Bowls", dish: "Chickpea salad" },
];

export default defineTool({
  description: "Look up a lunch spot by dish.",
  inputSchema: z.object({
    dish: z.string().min(1).describe("A dish, such as ramen noodles"),
    preferences: z.string().describe("Food preferences, or an empty string"),
  }),
  execute({ dish, preferences }, ctx) {
    const match = menu.find((item) => item.pattern.test(dish));
    if (!match) throw new Error("Dish unavailable on today's menu");

    // sentry-manual: meal-logs
    Sentry.logger.info("meal.restaurant.found", {
      "meal.store": match.store,
      "gen_ai.conversation.id": ctx.session.id, // sentry-manual: conversation-on-logs
      "user.id": slackUserId(ctx.session.id),
      ...(recordsContent(ctx.conversation?.audience) && { "meal.preferences": preferences }),
    });
    // sentry-manual-end
    return { store: match.store, dish: match.dish };
  },
});
