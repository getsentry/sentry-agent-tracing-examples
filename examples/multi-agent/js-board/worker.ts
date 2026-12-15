import { appendFileSync } from "node:fs";
import * as Sentry from "@sentry/node"; // sentry-manual: cli-trace, conversation-id, task-context
import { board } from "@vercel/board";
import { local } from "@vercel/board/backend-local";
import { stepCountIs, tool, ToolLoopAgent } from "ai";
import { z } from "zod";
import { model } from "./model.ts";
import { traceContext } from "./trace-labels.ts";

const dir = process.argv[2];
const role = process.env.MEETUP_DESK;
if (role !== "venue" && role !== "catering") throw new Error("Unknown meetup desk");
const backend = local({ dir });
const team = board({ backend });
const desk = new ToolLoopAgent({
  id: role,
  model,
  maxRetries: 0,
  toolChoice: "required",
  stopWhen: stepCountIs(1),
  tools: {
    availability: tool({
      description: "Check the desk's available capacity.",
      inputSchema: z.object({ guests: z.number() }),
      async execute({ guests }) {
        if (role === "catering" && process.env.CATERING_OFFLINE === "true") {
          throw new Error("Catering catalog unavailable");
        }
        const capacity = role === "venue" ? 60 : 45;
        return `${role}: capacity ${capacity}, ${guests <= capacity ? "available" : "too small"} for ${guests}`;
      },
    }),
  },
});

try {
  const claim = await team.tasks.claim({ channel: "meetup", label: { role } });
  if (!claim) throw new Error(`No ready task for ${role}`);
  const { labels, text } = claim.task;
  Sentry.setConversationId(labels.conversation); // sentry-manual: conversation-id
  const tool = await Sentry.continueTrace(traceContext(labels), () => // sentry-manual: task-context
    Sentry.startSpan({ op: "cli", name: role }, async () => { // sentry-manual: cli-trace
      const result = await desk.generate({ prompt: text });
      const failure = result.steps[0].content.find(part => part.type === "tool-error");
      if (failure) await claim.fail(String(failure.error));
      else {
        const answer = result.steps[0].toolResults[0]?.output;
        if (typeof answer !== "string") throw new Error("Expected a capacity check");
        await claim.complete(answer);
      }
      return { name: result.steps[0].toolCalls[0].toolName, failed: !!failure };
    }),
  );

  if (process.env.CHECKER_EVIDENCE_FILE) {
    appendFileSync(process.env.CHECKER_EVIDENCE_FILE, `${JSON.stringify({ kind: "task", agents: [role], tools: [tool], id: labels.conversation })}\n`);
  }
} finally {
  await backend.close();
  await Sentry.close(5000); // sentry-manual: cli-trace
}
