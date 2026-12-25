// Issues 12 and 24: @sentry/node 10.70 recorded a tool's input and result as gen_ai.tool.input and
// gen_ai.tool.output, and recorded them for customers who had opted out. Sentry stores both under
// gen_ai.tool.call.arguments / .result, so the opted-out customer's data is readable there.
// Expected: the checker fails the opted-out scenario, as it does under the current names.
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = path.resolve(process.argv[2] ?? ".");
const load = (file: string) => import(pathToFileURL(path.join(root, "tools/checker", file)).href);
const { loadJsSpanV2Fixture } = await load("test/fixture-loader.ts");
const { evaluateScenario } = await load("src/evaluator/index.ts");
const { isToolSpan } = await load("src/evaluator/tree.ts");

function verdict(names?: { input: string; output: string }) {
  const { manifest, capture, calls } = loadJsSpanV2Fixture("zdr-tenant");
  if (names) {
    // The payload is the one the same shop recorded for a customer who had not opted out.
    const real = loadJsSpanV2Fixture("regular-tenant").capture.spans.find(isToolSpan).data;
    const tool = capture.spans.find(isToolSpan).data;
    if (!real["gen_ai.tool.call.arguments"] || !real["gen_ai.tool.call.result"]) throw new Error("fixture has no tool payload");
    tool[names.input] = real["gen_ai.tool.call.arguments"];
    tool[names.output] = real["gen_ai.tool.call.result"];
  }
  return evaluateScenario(
    { cell: "chat/js-ai-sdk", manifest, scenarioName: "zdr-tenant", mode: "emulated", capture, recordedCalls: calls },
    { didHappen: true, blocked: false, exitCode: 0, recordedModelCalls: calls.length, strictModeMisses: 0, costUsd: 0 },
  );
}
const leakReported = (v: { unexpectedFailures: string[] }) => v.unexpectedFailures.includes("content-off-keeps-spans");

if (!verdict().passed) throw new Error("the unchanged capture should pass");
if (!leakReported(verdict({ input: "gen_ai.tool.call.arguments", output: "gen_ai.tool.call.result" }))) {
  console.log("FAIL: an opted-out customer's tool input and result pass the privacy check under their current names");
  process.exit(1);
}
if (!leakReported(verdict({ input: "gen_ai.tool.input", output: "gen_ai.tool.output" }))) {
  console.log("FAIL: an opted-out customer's tool input and result pass the privacy check as gen_ai.tool.input / gen_ai.tool.output");
  process.exit(1);
}
console.log("ok");
