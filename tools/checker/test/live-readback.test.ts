import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import type { Turn } from "../src/evidence.ts";
import { spanKey } from "../src/evaluator/tree.ts";
import { verifyLiveTracesInSentry } from "../src/runner.ts";
import { checkerFixturesDir } from "./fixture-loader.ts";

interface Recording {
  projectId: string;
  capture: Parameters<typeof verifyLiveTracesInSentry>[1];
  responses: Array<{ dataset: string; query: string; data: Array<Record<string, unknown>> }>;
  conversation?: { turn: Omit<Turn, "kind">; url: string; spans: Record<string, string>[] };
  logItem?: { url: string; itemId: string; attributes: Record<string, string>[] };
}

// Sentry's per-trace responses on Dec 15 for the Dec 10 chat/js-ai-sdk two-turns run.
function loadRecording(name = "chat-js-ai-sdk-two-turns"): Recording {
  const file = path.join(checkerFixturesDir(), "live-readback", `${name}.json`);
  return JSON.parse(fs.readFileSync(file, "utf8")) as Recording;
}

async function replay(recording: Recording, { indexedAt, usage }: {
  indexedAt?: number;
  usage?: { input: number; output: number };
} = {}) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (recording.conversation?.url === url.pathname + url.search) {
      return Response.json({ spans: recording.conversation.spans });
    }
    if (recording.logItem?.url === url.pathname + url.search) return Response.json(recording.logItem);
    const hit = recording.responses.find(
      (r) => r.dataset === url.searchParams.get("dataset") && r.query === url.searchParams.get("query"),
    );
    if (!hit) throw new Error(`No recorded Sentry response for ${url.search}`);
    if (indexedAt !== undefined && Date.now() < indexedAt) return Response.json({ data: [] });
    const fields = url.searchParams.getAll("field");
    const data = hit.data.map((row) => Object.fromEntries(Object.entries(row).filter(([k]) => fields.includes(k))));
    return new Response(JSON.stringify({ data }), { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const savedToken = process.env.SENTRY_AUTH_TOKEN;
  const savedOrg = process.env.SENTRY_ORG;
  process.env.SENTRY_ORG = "sentry-developer-experience";
  process.env.SENTRY_AUTH_TOKEN = "recorded";
  try {
    return await verifyLiveTracesInSentry(
      `https://public@o1.ingest.us.sentry.io/${recording.projectId}`,
      recording.capture,
      indexedAt === undefined ? { attempts: 1, usage, turns: recording.conversation && [{ kind: "turn", ...recording.conversation.turn }] } : {},
    );
  } finally {
    globalThis.fetch = realFetch;
    if (savedOrg === undefined) delete process.env.SENTRY_ORG;
    else process.env.SENTRY_ORG = savedOrg;
    if (savedToken === undefined) delete process.env.SENTRY_AUTH_TOKEN;
    else process.env.SENTRY_AUTH_TOKEN = savedToken;
  }
}

test("a traced error can be searchable by conversation while a log only shows the ID in its details", async () => {
  // The Dec 15 Eve public-channel and tool-failure runs, reduced to one log and one error.
  const recording = loadRecording("eve-signals");
  const errors = "errors-carry-conversation";
  const logs = "logs-carry-conversation";
  const observed = await replay(recording);
  assert.equal(observed.ok, true, observed.detail);
  assert.equal(observed.signals?.get(errors)?.status, "pass");
  assert.equal(observed.signals?.get(logs)?.status, "gap");
  assert.match(observed.signals!.get(logs)!.detail, /1 with the ID only in log details/);

  const traceRows = recording.responses.find(r => r.dataset === "logs" && r.data.length)!.data;
  const hits = recording.responses.find(r => r.dataset === "logs" && !r.data.length)!.data;
  hits.push(...traceRows.filter(row => row.id !== recording.logItem!.itemId));
  assert.equal((await replay(recording)).signals?.get(logs)?.status, "gap");
  recording.capture.logs!.push({ ...recording.capture.logs![0], trace_id: undefined });
  assert.equal((await replay(recording)).signals?.get(logs)?.status, "gap");
  hits.push(...traceRows.filter(row => row.id === recording.logItem!.itemId));
  assert.equal((await replay(recording)).signals?.get(logs)?.status, "inconclusive");
  recording.capture.logs!.pop();
  assert.equal((await replay(recording)).signals?.get(logs)?.status, "pass");

  const errorHits = recording.responses.find(r => r.dataset === "errors" && r.query.includes("gen_ai.conversation.id"))!;
  errorHits.data = [];
  recording.capture.logs![0].timestamp = 1;
  const missing = await replay(recording);
  assert.equal(missing.ok, true);
  assert.equal(missing.signals?.get(errors)?.status, "gap");
  assert.equal(missing.signals?.get(logs)?.status, "inconclusive");
});

test("the Conversations API must return the planner's own question and final answer", async () => {
  // Reduced to the planner span from the Dec 15 Mastra delegation run.
  const recording = loadRecording("mastra-planner");
  const rows = recording.conversation!.spans;
  const planner = rows[0];
  const passed = await replay(recording);
  assert.equal(passed.ok, true, passed.detail);
  assert.doesNotMatch(JSON.stringify(passed), /Harbour Hall|Plan a party/);

  rows.unshift({ ...planner, id: "delegate" });
  planner["gen_ai.output.messages"] = '{"text":"different"}';
  const changed = await replay(recording);
  assert.equal(changed.ok, false);
  assert.equal(changed.parts.find(p => p.part === "conversation-api")?.ok, false);

  const text = JSON.parse(rows[0]["gen_ai.output.messages"]).text;
  planner["gen_ai.output.messages"] = JSON.stringify([{ role: "assistant", parts: [{ type: "text", content: text }] }]);
  assert.equal((await replay(recording)).ok, true);
  planner.trace = "different";
  assert.equal((await replay(recording)).ok, false);
});

test("a live trace that becomes searchable after six minutes still passes without another model run", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  let settled = false;
  const result = replay(loadRecording(), { indexedAt: Date.now() + 360_000 }).finally(() => { settled = true; });
  for (let i = 0; !settled && i < 60; i++) {
    await setImmediate();
    t.mock.timers.tick(10_000);
  }
  assert.ok(settled, "Sentry readback did not finish within ten simulated minutes");
  const readback = await result;
  assert.equal(readback.ok, true, readback.detail);
});

test("live readback finds all three traces and still fails on a missing provider or span", async () => {
  const recording = loadRecording();
  const usage = { input: 8789, output: 353 };
  const passed = await replay(recording, { usage });
  assert.equal(passed.ok, true, passed.detail);
  assert.equal(passed.usage?.ok, true);
  const overcount = await replay(recording, { usage: { ...usage, output: usage.output - 1 } });
  assert.equal(overcount.usage?.ok, false);
  assert.match(passed.detail, /all 142 captured span\(s\) of 3 AI trace\(s\)/);

  const agent = recording.capture.spans.find((s) => s.op === "gen_ai.invoke_agent")!;
  const stored = passed.stored?.get(spanKey(agent.trace_id, agent.span_id));
  assert.equal(stored?.data["gen_ai.function_id"], "shopping-assistant");
  assert.equal(stored?.data["gen_ai.agent.name"], undefined);

  const noProvider = loadRecording();
  const modelRow = noProvider.responses.flatMap((r) => r.data).find((row) => "gen_ai.provider.name" in row)!;
  delete modelRow["gen_ai.provider.name"];
  const failedProvider = await replay(noProvider);
  assert.equal(failedProvider.ok, false);
  assert.match(failedProvider.detail, new RegExp(`model-calls: ${String(modelRow.id)} has no provider`));

  const lostSpan = loadRecording();
  const spanPage = lostSpan.responses.find((r) => r.data.length > 0 && Object.keys(r.data[0]).includes("trace") && !("gen_ai.conversation.id" in r.data[0]))!;
  const missing = spanPage.data.pop()!;
  const failedSpan = await replay(lostSpan);
  assert.equal(failedSpan.ok, false);
  assert.ok(failedSpan.detail.includes(String(missing.id)));
  assert.match(failedSpan.detail, /141 of 142/);
});
