import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import * as Sentry from "@sentry/node"; // sentry-manual: cli-trace, conversation-id, task-context
import { board } from "@vercel/board";
import { local } from "@vercel/board/backend-local";
import { stepCountIs, tool, ToolLoopAgent } from "ai";
import { z } from "zod";
import { model } from "./model.ts";
import { traceLabels } from "./trace-labels.ts";

const scenario = process.argv[2];
if (scenario !== "delegate" && scenario !== "tool-failure") throw new Error("Use delegate or tool-failure");
const dir = await mkdtemp(join(tmpdir(), "meetup-"));
const backend = local({ dir });
const team = board({ backend });
const conversation = randomUUID();

const planner = new ToolLoopAgent({
  id: "event-planner",
  model,
  maxRetries: 0,
  tools: {
    consult: tool({
      description: "Ask the venue and catering desks to check availability.",
      inputSchema: z.object({ venue: z.string(), catering: z.string() }),
      async execute(questions) {
        const headers = traceLabels({ ...Sentry.getTraceData() }); // sentry-manual: task-context
        for (const [role, text] of Object.entries(questions)) {
          await team.tasks.create("meetup", {
            text,
            labels: { role, conversation, ...headers }, // sentry-manual: task-context
          });
        }
        // The only input a worker needs is the board location and its desk.
        for (const role of ["venue", "catering"]) {
          await promisify(execFile)(process.execPath, ["--import", "./instrument.mjs", "worker.ts", dir], {
            env: { ...process.env, MEETUP_DESK: role, CATERING_OFFLINE: String(scenario === "tool-failure") },
          });
        }
        const { tasks } = await team.tasks.list({ state: "all" });
        return tasks.map(({ message: root }) => ({
          role: root.labels.role,
          state: root.task?.state,
          answer: root.task?.result ?? root.task?.reason,
        }));
      },
    }),
  },
  stopWhen: stepCountIs(2),
  prepareStep: ({ stepNumber }) => ({ toolChoice: stepNumber === 0 ? "required" : "none" }),
});

try {
  Sentry.setConversationId(conversation); // sentry-manual: conversation-id
  await Sentry.startSpan({ name: "plan meetup", op: "cli" }, async () => { // sentry-manual: cli-trace
    const result = await planner.generate({
      prompt: "Can we host a meetup for 40 people? Consult both desks once. Summarize their replies and flag any missing information.",
    });
    const consult = result.steps[0].toolResults[0];
    const replies = consult && !consult.dynamic ? consult.output : undefined;
    const cateringState = scenario === "tool-failure" ? "failed" : "completed";
    if (replies?.length !== 2 || !result.text.trim() ||
        !replies.some(r => r.role === "venue" && r.state === "completed" && r.answer) ||
        !replies.some(r => r.role === "catering" && r.state === cateringState && r.answer)) {
      throw new Error("Expected a reply from both desks and a summary", { cause: result.steps[0].content.find(part => part.type === "tool-error")?.error });
    }
    console.log(replies, result.text);
    if (process.env.CHECKER_EVIDENCE_FILE) {
      appendFileSync(process.env.CHECKER_EVIDENCE_FILE, `${JSON.stringify({ kind: "task", agents: ["event-planner"], tools: [{ name: consult.toolName, failed: false }], id: conversation })}\n`);
    }
  });
} finally {
  await backend.close();
  await rm(dir, { recursive: true, force: true });
  await Sentry.close(5000); // sentry-manual: cli-trace
}
