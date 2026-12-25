// Issue 2: Eve's AI spans travelled inside a transaction with no op. Sentry works out a missing op
// only for streamed spans, so these landed as op "default" and never showed in the AI Agents views.
// Expected: a required check fails.
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = path.resolve(process.argv[2] ?? ".");
const load = (file: string) => import(pathToFileURL(path.join(root, "tools/checker", file)).href);
const { checkerFixturesDir, loadJsSpanV2Fixture, readEnvelopes } = await load("test/fixture-loader.ts");
const { appendCapture, emptyCapture, envelopeLine } = await load("src/receiver/capture.ts");
const { evaluateScenario } = await load("src/evaluator/index.ts");

// A real @sentry/node envelope: one transaction, plus the AI spans the SDK pulled out of it.
const items = readEnvelopes(path.join(checkerFixturesDir(), "wire-formats", "js-transaction.ndjson"))[0]
  .trimEnd().split("\n").map((line: string) => JSON.parse(line));
const [header, transaction] = [items[0], items[2]];
const ai = items.find((item: any) => Array.isArray(item.items)).items;

function verdict(withOp: boolean) {
  const spans = ai.map((s: any) => {
    const data = Object.fromEntries(Object.entries(s.attributes).map(([k, v]: any) => [k, v.value]));
    const op = data["sentry.op"];
    if (!withOp) delete data["sentry.op"];
    return {
      trace_id: s.trace_id, span_id: s.span_id, parent_span_id: s.parent_span_id, description: s.name,
      start_timestamp: s.start_timestamp, timestamp: s.end_timestamp, status: s.status, data, ...(withOp ? { op } : {}),
    };
  });
  const body = { ...transaction, spans: [...transaction.spans, ...spans] };
  const capture = emptyCapture();
  appendCapture(capture, envelopeLine(Buffer.from([header, { type: "transaction" }, body].map((x) => JSON.stringify(x)).join("\n") + "\n"), "replay"));
  const manifest = {
    ...loadJsSpanV2Fixture("two-turns").manifest,
    scenarios: { "one-turn": { name: "one-turn", run: "", turns: 1 } }, privacy: [], expectedFailures: [],
  };
  return evaluateScenario(
    { cell: "chat/js-ai-sdk", manifest, scenarioName: "one-turn", mode: "emulated", capture, recordedCalls: [] },
    { didHappen: true, blocked: false, exitCode: 0, recordedModelCalls: 1, strictModeMisses: 0, costUsd: 0 },
  );
}

const control = verdict(true);
if (!control.passed) throw new Error(`the capture with ops should pass: ${control.unexpectedFailures.concat(control.inconclusiveChecks)}`);
if (verdict(false).passed) {
  console.log("FAIL: AI spans sent inside a transaction with no op pass every required check");
  process.exit(1);
}
console.log("ok");
