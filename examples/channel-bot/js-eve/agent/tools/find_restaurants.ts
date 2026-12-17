import * as Sentry from "@sentry/node"; // sentry-manual: meal-logs
import { defineTool } from "eve/tools";
import { z } from "zod";
import { recordsContent } from "../lib/audience";
import { slackUserId } from "../lib/conversation";

const menu = [
  { store: "Ramen Koda", dish: "Shoyu ramen" },
  { store: "Taqueria Norte", dish: "Black bean tacos" },
  { store: "Greenhouse Bowls", dish: "Chickpea salad" },
];

export default defineTool({
  description: "Look up a lunch spot by dish.",
  inputSchema: z.object({
    dish: z.string().min(1).describe("One keyword, like ramen, tacos or salad"),
    preferences: z.string().describe("Food preferences, or an empty string"),
  }),
  execute({ dish, preferences }, ctx) {
    const match = menu.find((item) => item.dish.toLowerCase().includes(dish.toLowerCase()));
    if (!match) throw new Error("Dish unavailable on today's menu");

    // sentry-manual: meal-logs
    Sentry.logger.info("meal.restaurant.found", {
      "meal.store": match.store,
      "gen_ai.conversation.id": ctx.session.id, // sentry-manual: conversation-on-logs
      "user.id": slackUserId(ctx.session.id),
      ...(recordsContent(ctx.conversation?.audience) && { "meal.preferences": preferences }),
    });
    // sentry-manual-end
    return match;
  },
});
