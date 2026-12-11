import * as Sentry from "@sentry/node"; // sentry-manual: conversation-id
import Fastify from "fastify";

import { agents } from "./team.ts";
import { chooseDepartment, judgeReply } from "./triage.ts";

const NOT_FOR_US = "Thanks for writing. This inbox is for Acme Store orders, so we can't help with this one.";

const app = Fastify();

app.post<{ Body: { ticketId: string; body: string } }>("/emails", async (request) => {
  const { ticketId, body: email } = request.body;
  Sentry.setConversationId(ticketId); // sentry-manual: conversation-id

  const department = await chooseDepartment(email);
  if (department === null) return { department, reply: NOT_FOR_US, score: null };

  const { text: reply } = await agents[department].generate({ prompt: email });
  const score = await judgeReply(email, reply);
  return { department, reply, score };
});

app.get("/health", async () => ({ ok: true }));

await app.listen({ port: Number(process.env.PORT ?? 3000) });
