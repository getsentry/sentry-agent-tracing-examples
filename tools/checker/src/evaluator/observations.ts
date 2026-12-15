import { bindTurns, compareTurns } from "../conversation.ts";
import type { Evidence, Task } from "../evidence.ts";
import type { CapturedSpan, RecordedHttpCall } from "../receiver/types.ts";
import { extractAnswersContainer } from "./row-checks.ts";
import { isModelInferenceCall } from "./request-rules.ts";
import { isAgentSpan, isDecideSpan, isModelCallSpan, type SpanTree } from "./tree.ts";
import type { CheckResult, EvaluationContext } from "./types.ts";

export function route(raw: unknown): string | null | undefined {
  const answers = extractAnswersContainer(raw);
  if (!answers) return;
  const items = answers.kind === "keyed" ? Object.values(answers.map) : answers.list;
  const fields = items.filter((a): a is Record<string, unknown> => !!a && typeof a === "object");
  const gate = fields.find(a => typeof a.probability === "number" || typeof a.noul === "number");
  const choice = fields.find(a => typeof a.choice === "string")?.choice;
  if (!gate || typeof choice !== "string") return;
  return Number(gate.probability ?? gate.noul) < 0.5 ? null : choice;
}

export function taskGroups(tree: SpanTree, tasks: Task[], crossProcess: boolean) {
  if (crossProcess) return [{ tasks, spans: tree.spans.filter(isAgentSpan) }];
  return tree.turns.map((turn, i) => ({
    tasks: tasks.slice(i, i + 1), spans: turn.spans.filter(isAgentSpan),
  }));
}

export function missingParticipants(
  groups: ReturnType<typeof taskGroups>, lookup: (s: CapturedSpan) => CapturedSpan,
) {
  return groups.some(({ tasks, spans }) => {
    const names = new Set(spans.map(span => {
      const data = lookup(span).data;
      return data["gen_ai.agent.name"] ?? data["gen_ai.function_id"];
    }));
    return tasks.some(task => task.agents.some(name => !names.has(name)));
  });
}

export function providerUsage(calls: RecordedHttpCall[]) {
  const requests = calls.filter(isModelInferenceCall);
  if (!requests.length || requests.some(r => r.status >= 400 || r.inputTokens === undefined)) return;
  return {
    input: requests.reduce((sum, r) => sum + r.inputTokens!, 0),
    output: requests.reduce((sum, r) => sum + (r.outputTokens ?? 0), 0),
  };
}

export function compareUsage(usage: { input: number; output: number }, rows: Record<string, unknown>[]) {
  const sum = (key: string) => rows.reduce((total, row) => total + Number(row[key] ?? 0), 0);
  const input = sum("gen_ai.usage.input_tokens"), output = sum("gen_ai.usage.output_tokens");
  return {
    ok: input === usage.input && output === usage.output,
    detail: `${input}/${usage.input} input and ${output}/${usage.output} output tokens compared with the provider`,
  };
}

export function checkObservations(ctx: EvaluationContext, evidence: Evidence, checks: CheckResult[]) {
  const { records, problem } = evidence;
  const { tree, manifest } = ctx;
  const add = (id: string, ok: boolean, detail: string) => {
    checks.push({ id, observation: true, status: ok ? "pass" : "fail", level: "required", detail, spanIds: [], expectedFailure: false });
  };
  add("app-evidence", !problem, problem ?? `${records.length} app action(s) (${records[0].kind})`);
  if (problem) return;
  const models = tree.spans.filter(isModelCallSpan);
  const usage = providerUsage(ctx.recordedCalls);
  if (usage && models.length) {
    const result = compareUsage(usage, models.map(s => s.data));
    add("provider-usage", result.ok, result.detail);
  }
  const turns = records.filter(r => r.kind === "turn");
  if (turns.length) {
    const conversations = bindTurns(tree, turns);
    const result = conversations && compareTurns([...conversations.values()].flat());
    add("conversation-text", !!result?.ok, result?.detail ?? "Cannot match app conversations to the captured turns.");
  }
  const decisions = records.filter(r => r.kind === "decision");
  if (decisions.length) {
    const match = decisions.length === tree.turns.length && decisions.every((d, i) => {
      const span = tree.turns[i].spans.find(isDecideSpan);
      return !!span && (!d.id || d.id === span.data["gen_ai.conversation.id"]) && route(span.data["gen_ai.output.messages"]) === d.choice;
    });
    add("routing-result", match, match ? "The recorded route matches the app." : "Wrong or missing route or conversation ID.");
  }
  const tasks = records.filter(r => r.kind === "task");
  if (tasks.length) {
    const shared = manifest.delegation === "cross-process";
    const groups = taskGroups(tree, tasks, shared);
    const matched = (shared || tasks.length === groups.length) && groups.every(({ tasks, spans }) =>
      spans.length >= tasks.flatMap(t => t.agents).length && tasks.every(t => !t.id ||
        spans.every(s => s.data["gen_ai.conversation.id"] === t.id)));
    add("task-runs", matched, matched ? "Jobs have the expected agent runs." : "Missing agent run or mismatched job ID.");
    const names = checks.find(c => c.id === "agents-named");
    if (matched && names?.status === "pass" && missingParticipants(groups, s => s)) {
      names.status = "fail";
      names.missing = ["distinct participants"];
      names.detail = "A participant in the app's job is missing from the recorded agent names.";
    }
  }
}
