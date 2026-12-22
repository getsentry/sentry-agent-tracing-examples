import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { readEvidence, type Observation } from "../src/evidence.ts";
import { evaluateScenario } from "../src/evaluator/index.ts";
import { attachOutcomes, storedSpan, verification } from "../src/evaluator/outcomes.ts";
import { isAgentSpan, spanKey } from "../src/evaluator/tree.ts";
import { loadJsFlueRunCapture, loadJsSpanV2Fixture } from "./fixture-loader.ts";

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const confirmed = { didHappen: true, blocked: false, exitCode: 0, strictModeMisses: 0, costUsd: 0 };

test("chat evidence binds the app's answer to the right thread and turn without saving either message", t => {
  const { manifest, capture, calls } = loadJsSpanV2Fixture("two-turns");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "app-evidence-"));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const file = path.join(dir, "actions");
  const records = [
    ["chat-a-mxdg780e", "Find me a hoodie", "Here is the Acme Hoodie from our storefront catalog."],
    ["chat-a-mxdg780e", "Tell me more about the acme-hoodie", "The Acme Hoodie is a heavyweight fleece hoodie priced at $50.00."],
    ["chat-b-mxdg780e", "Show me my recent orders", "You have three recent orders, including orders 1042, 1036, and 1029."],
  ].map(([id, prompt, reply]) => ({ kind: "turn", id, prompt: hash(prompt), reply: hash(reply) }));
  const run = () => evaluateScenario({
    cell: "chat/js-ai-sdk", manifest, capture, scenarioName: "two-turns", mode: "emulated", recordedCalls: calls,
    evidence: readEvidence(file, manifest, manifest.scenarios["two-turns"]),
  }, { ...confirmed, recordedModelCalls: calls.length });
  const incomplete = run();
  assert.ok(incomplete.unexpectedFailures.includes("app-evidence"));
  assert.equal(verification(incomplete).action, "unconfirmed");
  const write = (rows: unknown[]) => fs.writeFileSync(file, rows.map(row => JSON.stringify(row)).join("\n"));
  write(records.slice(1));
  assert.ok(run().unexpectedFailures.includes("app-evidence"));
  write(records);
  const ok = run();
  assert.equal(ok.passed, true);
  const report = verification(ok);
  assert.equal(report.action, "confirmed");
  assert.equal(report.capture, "gap");
  assert.equal(report.hosted, "unchecked");
  assert.equal(report.transcript, "unchecked");
  assert.equal(report.reference, "needs review");
  assert.doesNotMatch(JSON.stringify(ok), /hoodie/i);
  assert.ok(!JSON.stringify(ok).includes(records[0].reply));
  write([records[1], records[0], records[2]]);
  assert.ok(run().unexpectedFailures.includes("conversation-text"));
  write([records[0], records[1], { ...records[2], id: records[0].id }]);
  assert.ok(run().unexpectedFailures.includes("conversation-text"));
  write([{ kind: "private", prompt: records[0].prompt }]);
  assert.ok(readEvidence(file, manifest, manifest.scenarios["zdr-tenant"]).problem);
});

test("a reviewer named after the lead and a missing reviewer run are both regressions", () => {
  const { manifest, capture } = loadJsFlueRunCapture();
  const records: Observation[] = [1, 2].map(() => ({ kind: "task", agents: manifest.agents, tools: [{ name: "post_review", failed: false }] }));
  const run = () => evaluateScenario({
    cell: "background/js-flue", manifest, capture, scenarioName: "run", mode: "emulated",
    recordedCalls: [], evidence: { records },
  }, { ...confirmed, recordedModelCalls: capture.spans.filter(s => s.op === "gen_ai.chat").length });
  const result = run();
  const stored = new Map(capture.spans.map(s => [
    spanKey(s.trace_id, s.span_id),
    storedSpan({ ...s.data, trace: s.trace_id, id: s.span_id, "span.op": s.op }, s),
  ]));
  attachOutcomes(result, manifest, capture.spans, [], stored, records);
  const names = result.checks.find(c => c.id === "agents-named");
  assert.equal(names?.status, "fail");
  assert.ok(result.unexpectedFailures.includes("agents-named"));
  assert.ok(result.unexpectedFailures.includes("hosted/agents-named"));
  assert.equal(result.checks.find(c => c.id === "task-runs")?.status, "pass");
  assert.equal(result.checks.find(c => c.id === "observed-tools")?.hosted?.status, "pass");
  const incomplete = run();
  attachOutcomes(incomplete, manifest, capture.spans, [], stored);
  assert.ok(incomplete.unexpectedFailures.includes("hosted/task-runs"));
  assert.ok(incomplete.unexpectedFailures.includes("hosted/observed-tools"));
  const post = capture.spans.find(s => s.data["gen_ai.tool.name"] === "post_review")!;
  post.status = "internal_error";
  assert.ok(run().unexpectedFailures.includes("observed-tools"));
  const agent = capture.spans.find(isAgentSpan)!;
  capture.spans = capture.spans.filter(s => s.span_id !== agent.span_id);
  assert.ok(run().unexpectedFailures.includes("task-runs"));
});

test("a turn aborted by a tool needs the same failed call in the app and trace", () => {
  using dir = fs.mkdtempDisposableSync(path.join(os.tmpdir(), "tool-error-"));
  const file = path.join(dir.path, "actions");
  const { manifest, capture, calls } = loadJsSpanV2Fixture("tool-failure");
  const scenario = manifest.scenarios["tool-failure"];
  const run = () => evaluateScenario({
    cell: "chat/js-ai-sdk", manifest, capture, scenarioName: scenario.name, mode: "emulated",
    recordedCalls: calls, evidence: readEvidence(file, manifest, scenario),
  }, { ...confirmed, recordedModelCalls: calls.length });
  const write = (name: string, failed: boolean) =>
    fs.writeFileSync(file, JSON.stringify({ kind: "tool-error", tools: [{ name, failed }] }));
  write("refundOrder", true);
  assert.ok(run().unexpectedFailures.includes("app-evidence"));
  manifest.tools = "all";
  scenario.outcome = "tool-error";
  // The capture predates @sentry/node 11.29.0, which adds the error type.
  capture.spans.find(s => s.data["gen_ai.tool.name"] === "refundOrder")!.data["error.type"] = "Error";
  assert.equal(run().passed, true);
  write("refundOrder", false);
  assert.ok(run().unexpectedFailures.includes("app-evidence"));
  write("otherTool", true);
  assert.ok(run().unexpectedFailures.includes("observed-tools"));
});
