import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import { Mistral } from "@mistralai/mistralai";
import { HTTPClient } from "@mistralai/mistralai/lib/http";
import { runSession } from "./app.ts";
import { answer } from "./assistant.ts";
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

type Tool = { name: string; failed: boolean };

async function session(questions: string[], expected: RegExp[]) {
  const actions: { prompt: string; reply: Promise<string>; tools: Tool[] }[] = [];
  const id = await runSession(async () => questions.shift() ?? "/quit", (prompt, fail) => {
    const tools: Tool[] = [];
    const lookup: typeof lookupOrder = async (call, shouldFail) => {
      const tool = { name: call.function.name, failed: false };
      tools.push(tool);
      try {
        return await lookupOrder(call, shouldFail);
      } catch (error) {
        tool.failed = true;
        throw error;
      }
    };
    const reply = traceTurn(() => answer(prompt, fail, { client, model, lookup }));
    actions.push({ prompt, reply, tools });
    return reply;
  });
  for (const [i, { prompt, reply, tools }] of actions.entries()) {
    if (scenario === "tool-failure") {
      await assert.rejects(reply, /Order service unavailable \(demo\)/);
      record({ kind: "tool-error", tools });
    } else if (scenario === "provider-error") {
      await assert.rejects(reply, { statusCode: 500 });
      record({ kind: "error" });
    } else {
      const text = await reply;
      assert.match(text, expected[i]);
      record({ kind: "turn", id, prompt: digest(prompt), reply: digest(text), tools });
    }
  }
}

const first = "What item did I order in ORD-1001?";
if (scenario === "two-turns") {
  await session([first, "What day will that same order arrive?"], [/kettle/i, /thursday/i]);
  await session(["What item did I order in ORD-1002?"], [/mug/i]);
} else {
  await session(scenario === "tool-failure" ? ["/fail", first] : [first], []);
}
