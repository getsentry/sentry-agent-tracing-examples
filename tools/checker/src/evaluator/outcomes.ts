import type { LedgerEntry } from "../ledger/lint.ts";
import type { ExampleManifest } from "../manifest.ts";
import type { CapturedSpan } from "../receiver/types.ts";
import { hasUserRoleMessage } from "./shared-checks.ts";
import {
  buildSpanTree, isAgentSpan, isAiSpan, isDecideSpan, isErrorStatus, isModelCallSpan,
  isToolSpan, nearestAncestor, spanKey,
} from "./tree.ts";
import type { CheckResult, HostedOutcome as Outcome, ScenarioEvaluation } from "./types.ts";

export const outcomeFields = [
  "id", "trace", "parent_span", "span.op", "span.status", "gen_ai.operation.name",
  "gen_ai.agent.name", "gen_ai.function_id", "gen_ai.conversation.id", "gen_ai.tool.name", "error.type",
];

function text(value: unknown) {
  return typeof value === "string" && value.trim() ? value : undefined;
}

// Only the role check survives this boundary. Never copy a hosted message into a report.
export function storedSpan(row: Record<string, unknown>, source: CapturedSpan) {
  return {
    trace_id: String(row.trace),
    span_id: String(row.id),
    parent_span_id: text(row.parent_span),
    op: text(row["span.op"]) ?? "",
    status: text(row["span.status"]),
    start_timestamp: source.start_timestamp,
    timestamp: source.timestamp,
    source: source.source,
    data: {
      "gen_ai.operation.name": text(row["gen_ai.operation.name"]),
      "gen_ai.agent.name": text(row["gen_ai.agent.name"]),
      "gen_ai.function_id": text(row["gen_ai.function_id"]),
      "gen_ai.conversation.id": text(row["gen_ai.conversation.id"]),
      "gen_ai.tool.name": text(row["gen_ai.tool.name"]),
      "error.type": text(row["error.type"]),
      hasUser: hasUserRoleMessage(row["gen_ai.input.messages"], "hosted"),
    },
  } satisfies CapturedSpan;
}

export type StoredSpans = Map<string, CapturedSpan>;

function count(found: number, total: number, label: string): Outcome {
  if (!total) return { status: "inconclusive", detail: "No " + label };
  return { status: found === total ? "pass" : "gap", detail: `${found}/${total} ${label}` };
}

function measure(
  evaluation: ScenarioEvaluation, manifest: ExampleManifest, sent: CapturedSpan[], stored: StoredSpans,
): Map<string, Outcome> {
  const source = buildSpanTree(sent, [], []);
  const hosted = buildSpanTree([...stored.values()], [], []);
  const lookup = (span: CapturedSpan) => stored.get(spanKey(span.trace_id, span.span_id))!;
  const ai = source.spans.filter(isAiSpan);
  const agents = ai.filter(isAgentSpan);
  const tools = ai.filter(isToolSpan);
  const models = ai.filter(isModelCallSpan);
  const name = (s: CapturedSpan) => text(s.data["gen_ai.agent.name"]) ?? text(s.data["gen_ai.function_id"]);
  const named = (s: CapturedSpan) => manifest.agents.includes(name(s) ?? "");
  // Every Flue review delegates to both reviewers. All three being named after the lead hides their costs.
  const missingReviewers = evaluation.cell === "background/js-flue" && [...source.aiTraces.values()].some(spans => {
    const names = new Set(spans.filter(isAgentSpan).map(s => name(lookup(s))));
    return manifest.agents.some(agent => !names.has(agent));
  });
  const caller = (s: CapturedSpan) => nearestAncestor(s, hosted.byKey, isAgentSpan);
  const children = [...models, ...tools].filter(s => nearestAncestor(s, source.byKey, isAgentSpan));
  const results = new Map<string, Outcome>();
  results.set("agents-named", missingReviewers
    ? { status: "gap", detail: "Missing distinct names for the lead and both reviewers" }
    : count(agents.filter(s => named(lookup(s))).length, agents.length, "declared agent names or function IDs"));
  results.set("agent-name-on-children", missingReviewers
    ? { status: "gap", detail: "Calls cannot be separated by reviewer" }
    : count(children.filter(s => {
      const child = lookup(s);
      const parent = caller(child);
      const sentParent = nearestAncestor(s, source.byKey, isAgentSpan);
      return parent && parent.span_id === sentParent?.span_id && named(parent) && name(child) === name(parent);
    }).length, children.length, "calls attributed to the parent agent"));
  results.set("tools-under-agent", count(tools.filter(s => {
    const tool = lookup(s);
    return caller(tool) && tool.data["gen_ai.tool.name"];
  }).length, tools.length, "named tools under agents"));

  const failed = tools.filter(isErrorStatus);
  const errors = failed.map(lookup).filter(isErrorStatus);
  const typed = errors.filter(s => s.data["error.type"]);
  results.set("failed-tool-is-error", failed.length
    ? { status: typed.length === failed.length ? "pass" : "gap", detail: `${errors.length}/${failed.length} marked failed, ${typed.length} with error.type` }
    : { status: "gap", detail: "No failed tool captured to look up" });

  const first = new Map<string, CapturedSpan>();
  for (const s of models) {
    if (!["chat", "generate_content", "text_completion"].includes(String(s.data["gen_ai.operation.name"]))) continue;
    const key = text(s.data["gen_ai.conversation.id"]) ?? s.trace_id;
    if (!first.has(key)) first.set(key, s);
  }
  results.set("transcript-has-user-message", count([...first.values()].filter(s => lookup(s).data.hasUser).length,
    first.size, "first calls with a stored user role"));
  const decisions = ai.filter(isDecideSpan);
  results.set("decision-span", count(decisions.map(lookup).filter(s =>
    s.op === "gen_ai.decide" && s.data["gen_ai.operation.name"] === "decide"
  ).length, decisions.length, "classifications under gen_ai.decide"));
  const modelCount = models.map(lookup).filter(isModelCallSpan).length;
  results.set("one-span-per-model-call", {
    status: modelCount === evaluation.recordedModelCalls ? "pass" : "gap",
    detail: `${modelCount} model spans for ${evaluation.recordedModelCalls} observed requests`,
  });
  const conversations = ai.map(s => lookup(s).data["gen_ai.conversation.id"]);
  const distinct = new Set(conversations.filter(Boolean)).size;
  const split = manifest.row === "background" && [...source.aiTraces.values()].some(spans =>
    new Set(spans.filter(isAiSpan).map(s => lookup(s).data["gen_ai.conversation.id"])).size > 1);
  results.set("conversation-boundary", {
    status: !split && distinct && conversations.every(Boolean) && ai.every(s =>
      lookup(s).data["gen_ai.conversation.id"] === s.data["gen_ai.conversation.id"]) ? "pass" : "gap",
    detail: `${distinct} conversation ID${distinct === 1 ? "" : "s"}${split ? ", split within a trace" : ", compared with the IDs sent"}`,
  });
  return results;
}

// These SDK omissions are filled in by hosted Sentry. Losing that behavior is a regression.
const protectedOutcomes = new Map([
  ["chat/js-ai-sdk", ["agents-named"]],
  ["channel-bot/js-eve", ["agents-named"]],
  ["rag/python-langchain", ["agent-name-on-children"]],
  ["multi-agent/js-mastra", ["agent-name-on-children", "transcript-has-user-message"]],
  ["mcp/python-fastmcp", ["transcript-has-user-message"]],
  ["multi-agent/python-openai-agents", ["transcript-has-user-message"]],
  ["chat/python-pydantic-ai", ["transcript-has-user-message"]],
  ["classifier/python-typesafe", ["transcript-has-user-message"]],
]);

export function attachOutcomes(
  evaluation: ScenarioEvaluation, manifest: ExampleManifest, sent: CapturedSpan[],
  ledger: LedgerEntry[], stored?: StoredSpans,
) {
  const measured = stored ? measure(evaluation, manifest, sent, stored) : undefined;
  for (const check of evaluation.checks) {
    const entries = ledger.filter(e => e.checks.includes(check.id));
    check.app = entries.filter(e => e.status === "app-choice").map(e => e.id);
    check.workarounds = entries.filter(e => e.status === "worked-around").map(e => e.id);
    if (check.id === "live-sentry-readback" || check.id === "server-scrubbing") {
      check.hostedOnly = true;
      continue;
    }
    if (check.status === "skipped") continue;
    const result = measured?.get(check.id);
    if (result) {
      check.hosted = result;
      if (result.status !== "pass" && protectedOutcomes.get(evaluation.cell)?.includes(check.id)) {
        evaluation.unexpectedFailures.push("hosted/" + check.id);
        evaluation.passed = false;
      }
    }
  }
}

export function applicationCode(check: CheckResult): string {
  const parts = [];
  if (check.workarounds?.length) parts.push("Workaround " + check.workarounds.join(", "));
  if (check.app?.length) parts.push("App choice " + check.app.join(", "));
  return parts.join(" / ") || "No extra code listed";
}

export function recoveredChecks(scenarios: ScenarioEvaluation[]): string[] {
  if (!scenarios.every(s => s.passed)) return [];
  const candidates = new Set(scenarios.flatMap(s => s.unexpectedPasses));
  const checks = scenarios.flatMap(s => s.checks);
  return [...candidates].filter(id => checks.every(c =>
    c.id !== id || c.status === "pass" || c.status === "skipped"));
}
