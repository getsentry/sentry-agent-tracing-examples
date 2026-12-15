import { createHash, randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import * as Sentry from "@sentry/node"; // sentry-manual: cli-trace, conversation-id, flush-on-exit
import { embed, embedMany, stepCountIs, tool, ToolLoopAgent } from "ai";
import pg from "pg";
import { toSql } from "pgvector";
import { z } from "zod";

const scenario = process.argv[2];
if (!["answer", "public-article", "tool-failure"].includes(scenario)) {
  throw new Error("Choose answer, public-article or tool-failure.");
}
const publicGuide = scenario === "public-article";
const question = publicGuide ? "When does the shop open?" : "How long will the shop hold my repaired bike?";
const notes = [
  { title: "Where can I park?", text: "There is a rack at the south entrance." },
  publicGuide
    ? { title: "When does the shop open?", text: "The shop opens at 10 am." }
    : { title: "How long will the shop hold my repaired bike?", text: "Work order RG-9173. Hold for 17 days." },
];
const router = createOpenRouter({
  baseURL: process.env.MODEL_BASE_URL ?? "https://openrouter.ai/api/v1",
  apiKey: process.env.OPENROUTER_API_KEY,
  extraBody: { provider: { data_collection: "deny" } },
});
const model = router.textEmbeddingModel("openai/text-embedding-3-small");

async function nearestNote() {
  const { embedding } = await embed({ model, value: question, maxRetries: 0 });
  const { embeddings } = await embedMany({ model, values: notes.map((note) => note.title), maxRetries: 0 });
  const db = new pg.Client({
    connectionString: scenario === "tool-failure" ? "postgresql://127.0.0.1:1/unavailable" : process.env.DATABASE_URL,
  });
  try {
    await db.connect();
    await db.query("CREATE TEMP TABLE notes (body text, embedding vector(1536))");
    for (const [index, note] of notes.entries()) {
      await db.query("INSERT INTO notes VALUES ($1, $2)", [note.text, toSql(embeddings[index])]);
    }
    const { rows } = await db.query("SELECT body FROM notes ORDER BY embedding <=> $1 LIMIT 1", [toSql(embedding)]);
    return rows[0].body as string;
  } finally {
    await db.end();
  }
}

async function answer() {
  const conversationId = randomUUID();
  Sentry.setConversationId(conversationId); // sentry-manual: conversation-id
  const agentId = "bike-support";
  const agent = new ToolLoopAgent({
    id: agentId,
    telemetry: { functionId: agentId }, // sentry-manual: function-id
    model: router("openai/gpt-4o-mini"),
    instructions: "Use the lookup to answer briefly with digits. Omit work order IDs. If lookup fails, say records are unavailable and do not guess.",
    tools: {
      lookupArticle: tool({
        description: "Look up the rider's question in the shop records.",
        inputSchema: z.object({}),
        execute: nearestNote,
      }),
    },
    prepareStep: ({ stepNumber }) => ({
      toolChoice: stepNumber === 0 ? { type: "tool", toolName: "lookupArticle" } : "none",
    }),
    stopWhen: stepCountIs(2),
    maxRetries: 0,
  });
  const result = await agent.generate({ prompt: question });
  const lookup = result.steps[0].content.find((part) => part.type === "tool-error" || part.type === "tool-result");
  if (scenario === "tool-failure") {
    if (lookup?.type !== "tool-error" || !(lookup.error instanceof Error) || !lookup.error.message.includes("ECONNREFUSED")) {
      throw new Error("Expected the shop database to refuse the connection.");
    }
  } else if (lookup?.type !== "tool-result" || lookup.output !== notes[1].text) {
    throw new Error("Expected the nearest shop note.");
  }
  const expected = scenario === "tool-failure" ? /unavailable/i : publicGuide ? /\b10\b/ : /\b17\b/;
  if (!expected.test(result.text) || result.text.includes("RG-9173")) throw new Error("Unexpected shop answer.");
  console.log(result.text);
  if (process.env.CHECKER_EVIDENCE_FILE) {
    const hash = (text: string) => createHash("sha256").update(text).digest("hex");
    const turn = { kind: "turn", prompt: hash(question), reply: hash(result.text), id: conversationId };
    appendFileSync(process.env.CHECKER_EVIDENCE_FILE, `${JSON.stringify(turn)}\n`);
  }
}

try {
  await Sentry.startSpan({ name: "Bike shop support", op: "cli" }, answer); // sentry-manual: cli-trace
} finally {
  await Sentry.close(5000); // sentry-manual: flush-on-exit
}
