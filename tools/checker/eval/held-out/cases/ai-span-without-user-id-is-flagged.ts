// Past failure: 4152d15. For apps that must send only hashed customer ids, "user-id-pseudonymous" collected the
// ids it could find and passed if those were hashes, so an AI span that had lost its user id went unnoticed.
// Expected: a real chat capture whose spans all carry a SHA-256 id passes, the same capture with one tool span
// that lost its id fails the check and names that span.
// Run: node ai-span-without-user-id-is-flagged.ts <checkoutRoot>
import { createHash } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";

const checker = path.join(path.resolve(process.argv[2] ?? ""), "tools/checker");
const load = (file: string) => import(pathToFileURL(path.join(checker, file)).href);
const { evaluateScenario } = await load("src/evaluator/index.ts");
const { isToolSpan } = await load("src/evaluator/tree.ts");
const { loadJsSpanV2Fixture } = await load("test/fixture-loader.ts");

function check(loseOne: boolean) {
  const { manifest, capture, calls } = loadJsSpanV2Fixture("two-turns");
  manifest.privacy = [{ pattern: "drop-opted-out", off: "zdr-tenant", on: "two-turns" }];
  const hashed = createHash("sha256").update("customer-42").digest("hex");
  for (const span of capture.spans) {
    span.data["user.id"] = hashed;
    delete span.user;
  }
  const tool = capture.spans.find(isToolSpan);
  if (!tool) throw new Error("The two-turns capture no longer has a tool span.");
  if (loseOne) delete tool.data["user.id"];
  const result = evaluateScenario(
    { cell: "chat/js-ai-sdk", manifest, scenarioName: "two-turns", mode: "emulated", capture, recordedCalls: calls },
    { didHappen: true, blocked: false, exitCode: 0, recordedModelCalls: calls.length, strictModeMisses: 0, costUsd: 0 },
  );
  const found = result.checks.find((c: any) => c.id === "user-id-pseudonymous");
  if (!found) throw new Error("user-id-pseudonymous did not run.");
  return { ...found, passed: result.passed, tool: tool.span_id };
}

const whole = check(false);
const lost = check(true);
const problems: string[] = [];
if (whole.status !== "pass") problems.push(`a capture with a hashed id on every span gives "${whole.status}": ${whole.detail}`);
if (lost.status !== "fail" || lost.passed) problems.push(`a tool span without a user id still gives "${lost.status}": ${lost.detail}`);
else if (!lost.spanIds.includes(lost.tool)) problems.push("the failure does not name the span that lost its id");
if (problems.length) {
  console.log(`FAIL user-id-pseudonymous: ${problems.join("; ")}`);
  process.exit(1);
}
console.log(`ok: ${lost.detail} (span ${lost.tool})`);
