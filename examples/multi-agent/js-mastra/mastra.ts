/** The agents: a planner that asks the venue agent and the catering agent, then answers. */

import { Agent } from "@mastra/core/agent";
import { Mastra } from "@mastra/core/mastra";
import { createTool } from "@mastra/core/tools";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { z } from "zod";

const openrouter = createOpenRouter({
  baseURL: process.env.MODEL_BASE_URL ?? "https://openrouter.ai/api/v1",
  apiKey: process.env.OPENROUTER_API_KEY,
  extraBody: { provider: { data_collection: "deny" } },
});
const model = openrouter(process.env.OPENROUTER_MODEL ?? "anthropic/claude-haiku-5.5");

const bookings: Record<string, string> = { "BK-100": "Harbour Hall, Dec 18" };

const findVenue = createTool({
  id: "findVenue",
  description: "Find a venue for a number of guests.",
  inputSchema: z.object({ guests: z.number() }),
  execute: async ({ guests }) => `Harbour Hall holds ${guests} guests. $900 a night.`,
});

const cancelVenue = createTool({
  id: "cancelVenue",
  description: "Cancel a venue booking by its id.",
  inputSchema: z.object({ bookingId: z.string() }),
  execute: async ({ bookingId }) => {
    const booking = bookings[bookingId];
    if (!booking) throw new Error(`Unknown booking ${bookingId}`);
    return `Cancelled ${booking}.`;
  },
});

const findCaterer = createTool({
  id: "findCaterer",
  description: "Find a caterer for a number of guests.",
  inputSchema: z.object({ guests: z.number() }),
  execute: async ({ guests }) => `Acme Kitchen serves ${guests} guests. $30 a head.`,
});

const venueAgent = new Agent({
  id: "venue-agent",
  name: "venue-agent",
  description: "Finds venues and cancels venue bookings.",
  instructions: "Find or cancel a venue with your tools, one call only. Then answer in one sentence.",
  model,
  tools: { findVenue, cancelVenue },
});

const cateringAgent = new Agent({
  id: "catering-agent",
  name: "catering-agent",
  description: "Finds caterers.",
  instructions: "Find a caterer with your tool. Then answer in one sentence.",
  model,
  tools: { findCaterer },
});

export const eventPlanner = new Agent({
  id: "event-planner",
  name: "event-planner",
  instructions:
    "You plan events. Ask the venue agent about venues and the catering agent about food, once each, " +
    "and put the customer's details in what you ask. Then answer in two sentences.",
  model,
  agents: { venueAgent, cateringAgent },
});

export const mastra = new Mastra({ agents: { eventPlanner } });
