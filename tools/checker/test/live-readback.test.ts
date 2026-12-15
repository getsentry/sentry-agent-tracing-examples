import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { spanKey } from "../src/evaluator/tree.ts";
import { verifyLiveTracesInSentry } from "../src/runner.ts";
import { checkerFixturesDir } from "./fixture-loader.ts";

interface Recording {
  projectId: string;
  capture: Parameters<typeof verifyLiveTracesInSentry>[1];
  responses: Array<{ dataset: string; query: string; data: Array<Record<string, unknown>> }>;
}

// Sentry's per-trace responses on Dec 15 for the Dec 10 chat/js-ai-sdk two-turns run.
function loadRecording(): Recording {
  const file = path.join(checkerFixturesDir(), "live-readback", "chat-js-ai-sdk-two-turns.json");
  return JSON.parse(fs.readFileSync(file, "utf8")) as Recording;
}

async function replay(recording: Recording, indexedAt?: number) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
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
  process.env.SENTRY_AUTH_TOKEN = "recorded";
  try {
    return await verifyLiveTracesInSentry(
      `https://public@o1.ingest.us.sentry.io/${recording.projectId}`,
      recording.capture,
      indexedAt === undefined ? { attempts: 1 } : {},
    );
  } finally {
    globalThis.fetch = realFetch;
    if (savedToken === undefined) delete process.env.SENTRY_AUTH_TOKEN;
    else process.env.SENTRY_AUTH_TOKEN = savedToken;
  }
}

test("a live trace that becomes searchable after six minutes still passes without another model run", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  let settled = false;
  const result = replay(loadRecording(), Date.now() + 360_000).finally(() => { settled = true; });
  for (let i = 0; !settled && i < 60; i++) {
    await setImmediate();
    t.mock.timers.tick(10_000);
  }
  assert.ok(settled, "Sentry readback did not finish within ten simulated minutes");
  const readback = await result;
  assert.equal(readback.ok, true, readback.detail);
});

test("live readback finds all three traces and still fails on a missing provider or span", async () => {
  const passed = await replay(loadRecording());
  assert.equal(passed.ok, true, passed.detail);
  assert.match(passed.detail, /all 142 captured span\(s\) of 3 AI trace\(s\)/);

  const noProvider = loadRecording();
  const modelRow = noProvider.responses.flatMap((r) => r.data).find((row) => "gen_ai.provider.name" in row)!;
  delete modelRow["gen_ai.provider.name"];
  const failedProvider = await replay(noProvider);
  assert.equal(failedProvider.ok, false);
  assert.match(failedProvider.detail, new RegExp(`model-calls: ${String(modelRow.id)} has no provider`));

  const lostSpan = loadRecording();
  const spanPage = lostSpan.responses.find((r) => r.data.length > 0 && Object.keys(r.data[0]).includes("trace") && !("gen_ai.conversation.id" in r.data[0]))!;
  spanPage.data.pop();
  const failedSpan = await replay(lostSpan);
  assert.equal(failedSpan.ok, false);
  assert.match(failedSpan.detail, /spans: 1 of 142 captured span\(s\) not stored/);
});

test("live checks distinguish a searchable agent from its unlabelled model calls", async () => {
  const recording = loadRecording();
  const result = await replay(recording);
  assert.equal(result.ok, true, result.detail);
  assert.ok(result.stored);
  const spans = recording.capture.spans;
  const agent = spans.find((s) => s.op === "gen_ai.invoke_agent")!;
  const chat = spans.find((s) => s.op === "gen_ai.generate_content")!;
  assert.equal(result.stored.get(spanKey(agent.trace_id, agent.span_id))?.data["gen_ai.agent.name"], "shopping-assistant");
  assert.equal(result.stored.get(spanKey(chat.trace_id, chat.span_id))?.data["gen_ai.agent.name"], undefined);
});
