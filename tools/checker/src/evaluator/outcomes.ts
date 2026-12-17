import { isRetrievalSpan } from "./row-checks.ts";
import { loadContracts } from "../contracts/schema.ts";
import type { Observation } from "../evidence.ts";
import { missingParticipants, route, taskGroups, toolsMatch } from "./observations.ts";
import type { LedgerEntry } from "../ledger/entries.ts";
import type { ExampleManifest } from "../manifest.ts";
import type { CapturedSpan } from "../receiver/types.ts";
import { hasUserRoleMessage } from "./shared-checks.ts";
import {
  buildSpanTree, isAgentSpan, isAiSpan, isDecideSpan, isEmbeddingsSpan, isErrorStatus, isModelCallSpan,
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
export function storedSpan(row: Record<string, unknown>, source: CapturedSpan, routing?: ExampleManifest["routing"]) {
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
      ...(routing && isDecideSpan(source) ? { route: route(row["gen_ai.output.messages"], routing) } : {}),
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
  evaluation: ScenarioEvaluation, manifest: ExampleManifest, sent: CapturedSpan[], stored: StoredSpans, records: Observation[], turnJoinAttribute?: string,
): Map<string, Outcome> {
  const tasks = records.filter(r => r.kind === "task");
  const decisions = records.filter(r => r.kind === "decision");
  const source = buildSpanTree(sent, [], [], { turnJoinAttribute });
  const hosted = buildSpanTree([...stored.values()], [], []);
  const lookup = (span: CapturedSpan) => stored.get(spanKey(span.trace_id, span.span_id))!;
  const ai = source.spans.filter(isAiSpan);
  const agents = ai.filter(isAgentSpan);
  const tools = ai.filter(isToolSpan);
  const models = ai.filter(isModelCallSpan);
  const name = (s: CapturedSpan) => text(s.data["gen_ai.agent.name"]) ?? text(s.data["gen_ai.function_id"]);
  const named = (s: CapturedSpan) => manifest.agents.includes(name(s) ?? "");
  const caller = (s: CapturedSpan) => nearestAncestor(s, hosted.byKey, isAgentSpan);
  const children = [...models, ...tools].filter(s => nearestAncestor(s, source.byKey, isAgentSpan));
  const results = new Map<string, Outcome>();
  results.set("agents-named", count(agents.filter(s => named(lookup(s))).length, agents.length, "declared agent names or function IDs"));
  results.set("agent-name-on-children", count(children.filter(s => {
      const child = lookup(s);
      const parent = caller(child);
      const sentParent = nearestAncestor(s, source.byKey, isAgentSpan);
      return parent && parent.span_id === sentParent?.span_id && named(parent) && name(child) === name(parent);
    }).length, children.length, "calls attributed to the parent agent"));
  results.set("tools-under-agent", count(tools.filter(s => {
    const tool = lookup(s);
    return caller(tool) && tool.data["gen_ai.tool.name"] &&
      tool.data["gen_ai.tool.name"] === s.data["gen_ai.tool.name"] && isErrorStatus(tool) === isErrorStatus(s);
  }).length, tools.length, "named tools under agents"));

  if (manifest.tools && records.some(r => "tools" in r)) {
    const ok = toolsMatch(hosted, records, manifest.tools, manifest.delegation === "cross-process");
    results.set("observed-tools", { status: ok ? "pass" : "gap", detail: ok
      ? "Stored tools match the app." : "Stored tools differ from the app." });
  }
  if (tasks.length) {
    const groups = taskGroups(source, tasks, manifest.delegation === "cross-process");
    if (missingParticipants(groups, lookup)) {
      const gap = { status: "gap", detail: "A participant in the app's job has no distinct agent name." } as const;
      results.set("agents-named", gap);
      results.set("agent-name-on-children", gap);
    }
    const matching = groups.filter(group => group.tasks.length && group.spans.length &&
      group.spans.every(s => isAgentSpan(lookup(s)) && group.tasks.every(t =>
        !t.id || lookup(s).data["gen_ai.conversation.id"] === t.id)));
    results.set("task-runs", count(matching.length, groups.length, "jobs with the same agent runs and IDs"));
  }
  if (decisions.length) {
    results.set("routing-result", count(decisions.filter((d, i) => {
      const first = source.turns[i]?.spans.find(isDecideSpan);
      if (!first) return false;
      const span = lookup(first);
      return isDecideSpan(span) && span.data.route === d.choice && (!d.id || span.data["gen_ai.conversation.id"] === d.id);
    }).length, decisions.length, "routes matching the app"));
  }

  const embeddings = ai.filter(isEmbeddingsSpan);
  const retrievals = source.spans.filter(s => source.aiTraces.has(s.trace_id) && isRetrievalSpan(s));
  results.set("query-embedded", count(embeddings.map(lookup).filter(isEmbeddingsSpan).length,
    embeddings.length, "embedding calls"));
  results.set("retrieval-traced", count(retrievals.filter(s => lookup(s).op === s.op).length,
    retrievals.length, "lookups with the original operation"));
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
  const classifiers = ai.filter(isDecideSpan);
  results.set("decision-span", count(classifiers.map(lookup).filter(s =>
    s.op === "gen_ai.decide" && s.data["gen_ai.operation.name"] === "decide"
  ).length, classifiers.length, "classifications under gen_ai.decide"));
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

export function attachOutcomes(
  evaluation: ScenarioEvaluation, manifest: ExampleManifest, sent: CapturedSpan[],
  ledger: LedgerEntry[], stored?: StoredSpans, records: Observation[] = [],
) {
  const contracts = loadContracts();
  const row = contracts.rowsById.get(manifest.row);
  const rules = [...contracts.shared.checks, ...contracts.shared.observations, ...(row?.checks ?? [])];
  const measured = stored ? measure(evaluation, manifest, sent, stored, records, row?.turnJoinAttribute) : undefined;
  for (const check of evaluation.checks) {
    const entries = ledger.filter(e => e.checks.includes(check.id));
    check.app = entries.filter(e => e.status === "app-choice").map(e => e.id);
    check.workarounds = entries.filter(e => e.status === "worked-around").map(e => e.id);
    if (check.id === "live-sentry-readback" || check.id === "server-scrubbing") {
      check.hostedOnly = true;
      continue;
    }
    if (check.status === "skipped") continue;
    const policy = rules.find(rule => rule.id === check.id)?.hosted;
    const required = check.expectedFailure
      ? manifest.expectedFailures.some(f => f.check === check.id && f.hosted === "required")
      : policy === "required" || (policy === "required-for-tasks" && manifest.evidence === "task");
    check.hosted ??= measured?.get(check.id);
    if (required && stored && !check.hosted) {
      check.hosted = { status: "inconclusive", detail: "Missing required comparison with stored spans." };
    }
    if (required && check.hosted && check.hosted.status !== "pass") {
      evaluation.unexpectedFailures.push("hosted/" + check.id);
      evaluation.passed = false;
    }
  }
}

function stage(statuses: string[]) {
  if (statuses.includes("fail") || statuses.includes("gap")) return "gap";
  if (!statuses.length || statuses.some(status => status !== "pass")) return "unchecked";
  return "pass";
}

export function verification(run: ScenarioEvaluation) {
  const check = (id: string) => run.checks.find(c => c.id === id);
  const required = run.checks.filter(c => c.level === "required" && c.status !== "skipped");
  const confirmed = run.didHappen && check("app-evidence")?.status === "pass";
  const captured = required.filter(c => !c.hostedOnly && c.id !== "app-evidence");
  const capture = confirmed ? stage(captured.map(c => c.status)) : "unchecked";

  const hostedChecks = required.filter(c => c.hostedOnly && c.id !== "conversations-frontend");
  const hosted = check("opted-out-sends-nothing")?.status === "pass" ? "off"
    : !check("live-sentry-readback") ? "unchecked"
    : stage([...hostedChecks.map(c => c.status), ...required.flatMap(c => c.hosted ? [c.hosted.status] : [])]);
  const replay = check("conversations-frontend");
  const transcript = check("conversation-text") ? stage(replay ? [replay.status] : []) : "off";
  const stages = [capture, hosted, transcript];
  const reference = !run.passed || stages.includes("gap") ? "needs review"
    : stages.includes("unchecked") ? "unverified" : "verified";
  return { action: confirmed ? "confirmed" : "unconfirmed", capture, hosted, transcript, reference } as const;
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
