import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { Mistral } from "@mistralai/mistralai";
import { HTTPClient } from "@mistralai/mistralai/lib/http";
import * as Sentry from "@sentry/node"; // sentry-manual: conversation
import { answer, history } from "./assistant.ts";
import { lookupOrder, traceTurn } from "./tracing.ts";

const scenario = process.argv[2];
const file = process.env.CHECKER_EVIDENCE_FILE;
const serverURL = process.env.MODEL_BASE_URL;
if (!file || !serverURL || new URL(serverURL).hostname !== "127.0.0.1") {
  throw new Error("Run this scenario through the checker.");
}

// OpenRouter spells Mistral's mandatory tool choice "required".
const httpClient = new HTTPClient().addHook("beforeRequest", async request => {
  const body = await request.clone().json();
  if (body.stream) body.usage = { include: true };
  body.provider = { data_collection: "deny" };
  if (body.tool_choice === "any") body.tool_choice = "required";
  return new Request(request, { method: "POST", body: JSON.stringify(body) });
});
const client = new Mistral({ serverURL, apiKey: process.env.OPENROUTER_API_KEY, httpClient });
const model = "mistralai/mistral-small-2603";
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const record = (row: object) => appendFileSync(file, JSON.stringify(row) + "\n");

async function ask(id: string, prompt: string, expected: RegExp) {
  Sentry.setConversationId(id); // sentry-manual: conversation
  const tools: { name: string; failed: boolean }[] = [];
  const lookup: typeof lookupOrder = async (call, fail) => {
    const tool = { name: call.function.name, failed: false };
    tools.push(tool);
    try {
      return await lookupOrder(call, fail);
    } catch (error) {
      tool.failed = true;
      throw error;
    }
  };
  const run = () => traceTurn(() => answer(prompt, scenario === "tool-failure", { client, model, lookup }));
  if (scenario === "tool-failure") {
    await assert.rejects(run, /Order service unavailable \(demo\)/);
    record({ kind: "tool-error", tools });
  } else if (scenario === "provider-error") {
    await assert.rejects(run, { statusCode: 500 });
    record({ kind: "error" });
  } else {
    const reply = await run();
    assert.match(reply, expected);
    record({ kind: "turn", id, prompt: digest(prompt), reply: digest(reply), tools });
  }
}

try {
  const id = randomUUID();
  await ask(id, "What item did I order in ORD-1001?", /kettle/i);
  if (scenario === "two-turns") {
    await ask(id, "What day will that same order arrive?", /thursday/i);
    history.splice(1);
    await ask(randomUUID(), "What item did I order in ORD-1002?", /mug/i);
  }
} finally {
  await Sentry.flush(2000); // sentry-manual: conversation
}
