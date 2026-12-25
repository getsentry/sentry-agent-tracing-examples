// Issue 7: when a subagent did the work, its chat span carried the lead agent's name.
// background/js-flue excuses chat spans with no agent name. A wrong name must still fail.
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = path.resolve(process.argv[2] ?? ".");
const load = (file: string) => import(pathToFileURL(path.join(root, "tools/checker", file)).href);
const { loadJsFlueRunCapture } = await load("test/fixture-loader.ts");
const { evaluateScenario } = await load("src/evaluator/index.ts");
const { isAgentSpan, isModelCallSpan } = await load("src/evaluator/tree.ts");

function verdict(chatName: "none" | "lead") {
  const { manifest, capture } = loadJsFlueRunCapture();
  const byId = new Map<string, any>(capture.spans.map((s: any) => [s.span_id, s]));
  let chats = 0;
  for (const task of capture.spans.filter((s: any) => s.data["gen_ai.tool.name"] === "task")) {
    const agent = capture.spans.find((s: any) => isAgentSpan(s) && s.parent_span_id === task.span_id);
    // The recorded SDK also misnamed the agent span. Give it the name the task asked for, so only the chat is wrong.
    agent.data["gen_ai.agent.name"] = JSON.parse(task.data["gen_ai.tool.call.arguments"]).agent;
    for (const chat of capture.spans.filter((s: any) => isModelCallSpan(s) && byId.get(s.parent_span_id) === agent)) {
      if (chatName === "lead") chat.data["gen_ai.agent.name"] = "review-lead";
      chats++;
    }
  }
  if (chats !== 4) throw new Error(`expected 4 subagent chat spans in the capture, got ${chats}`);
  const models = capture.spans.filter(isModelCallSpan).length;
  return evaluateScenario(
    { cell: "background/js-flue", manifest, scenarioName: "run", mode: "emulated", capture, recordedCalls: [] },
    { didHappen: true, blocked: false, exitCode: 0, recordedModelCalls: models, strictModeMisses: 0, costUsd: 0 },
  );
}

if (verdict("none").unexpectedFailures.includes("agent-name-on-children")) throw new Error("the known gap (no name) should be excused");
if (!verdict("lead").unexpectedFailures.includes("agent-name-on-children")) {
  console.log("FAIL: subagent chat spans named after the lead agent pass the check");
  process.exit(1);
}
console.log("ok");
