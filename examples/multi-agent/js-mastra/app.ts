import * as Sentry from "@sentry/node"; // sentry-manual: conversation-id, flush-on-exit
import Fastify from "fastify";

import { mastra } from "./mastra.ts";

const app = Fastify();

app.post<{ Body: { eventId: string; message: string } }>("/events", async (request) => {
  const { eventId, message } = request.body;
  Sentry.setConversationId(eventId); // sentry-manual: conversation-id

  const { text: reply } = await mastra.getAgent("eventPlanner").generate(message);
  return { reply };
});

// sentry-manual: flush-on-exit
process.once("SIGTERM", async () => {
  await app.close();
  await Sentry.close(2000);
});

app.get("/health", async () => ({ ok: true }));

await app.listen({ port: Number(process.env.PORT ?? 3000) });
