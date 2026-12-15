import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";
import type { Turn } from "./evidence.ts";
import type { CapturedSpan } from "./receiver/types.ts";
import { isAgentSpan, isEmbeddingsSpan, isModelCallSpan, nearestAncestor, spanKey, type SpanTree } from "./evaluator/tree.ts";

type Row = Record<string, unknown>;
type BoundTurn = { id: string; prompt: CapturedSpan; reply: CapturedSpan; expected: Turn };
export type Conversations = Map<string, BoundTurn[]>;

function input(data: Row) {
  return data["gen_ai.input.messages"] ?? data["gen_ai.request.messages"];
}

function output(data: Row) {
  return data["gen_ai.output.messages"] ?? data["gen_ai.response.text"];
}

export function bindTurns(tree: SpanTree, expected: Turn[]): Conversations | undefined {
  if (tree.turns.length !== expected.length) return;
  const turns: BoundTurn[] = [];
  const groups = new Map<string, string>();
  for (const [i, turn] of expected.entries()) {
    const spans = tree.turns[i].spans;
    const roots = spans.filter(s => isAgentSpan(s) && !nearestAncestor(s, tree.byKey, isAgentSpan));
    const first = roots[0], last = roots.at(-1);
    if (!first || !last) return;
    const id = first.data["gen_ai.conversation.id"];
    if (typeof id !== "string" || !id || (turn.id && id !== turn.id) || id !== last.data["gen_ai.conversation.id"]) return;
    const key = turn.group ?? turn.id ?? id;
    if (groups.has(key) && groups.get(key) !== id) return;
    groups.set(key, id);

    const ownModelCalls = (owner: CapturedSpan) => spans.filter(s => isModelCallSpan(s) && !isEmbeddingsSpan(s)
      && nearestAncestor(s, tree.byKey, isAgentSpan) === owner);
    const prompt = input(first.data) == null ? ownModelCalls(first)[0] ?? first : first;
    const reply = output(last.data) == null ? ownModelCalls(last).at(-1) ?? last : last;
    turns.push({ id, prompt, reply, expected: turn });
  }
  const grouped = Map.groupBy(turns, turn => turn.id);
  if (grouped.size === groups.size) return grouped;
}

export function compareTurns(turns: BoundTurn[], rows?: Row[]) {
  const byKey = rows && new Map(rows.map(row => [spanKey(String(row.trace), String(row.id)), row]));
  const read = (span: CapturedSpan) => byKey ? byKey.get(spanKey(span.trace_id, span.span_id)) : span.data;
  let prompts = 0, replies = 0;
  for (const { id, prompt, reply, expected } of turns) {
    const a = read(prompt), b = read(reply);
    if (a?.["gen_ai.conversation.id"] !== id || b?.["gen_ai.conversation.id"] !== id) return;
    if (matches(input(a), "user", expected.prompt, expected.block)) prompts++;
    if (matches(output(b), "assistant", expected.reply)) replies++;
  }
  return { ok: prompts === turns.length && replies === turns.length,
    detail: `${prompts}/${turns.length} prompts and ${replies}/${turns.length} replies match in order` };
}

function matches(raw: unknown, role: string, digest: string, block?: string) {
  const same = (value: unknown) => {
    if (typeof value !== "string") return false;
    const content = block ? value.split(`<${block}>\n`)[1]?.split(`\n</${block}>`)[0] : value;
    return !!content && createHash("sha256").update(content).digest("hex") === digest;
  };
  if (same(raw)) return true;
  let value = raw;
  if (typeof raw === "string") {
    try { value = JSON.parse(raw); } catch { return false; }
  }
  if (value && typeof value === "object" && "text" in value) return same(value.text);
  if (!Array.isArray(value)) return false;
  const message = value.findLast(m => m?.role === role);
  if (typeof message?.content === "string") return same(message.content);
  const parts = message?.parts ?? message?.content;
  if (!Array.isArray(parts)) return false;
  const text = parts.filter((p: Row) => p.type === "text").map((p: Row) => p.content ?? p.text);
  return text.length > 0 && text.every((v: unknown) => typeof v === "string") && same(text.join(""));
}

// Keep the frontend and all its dependencies in a separate Sentry checkout.
export function replayConversation(frontend: string, conversations: {spans: Row[]; turns: Turn[]}[]) {
  const scripts = path.resolve(import.meta.dirname, "../scripts");
  const envWithoutSecrets = { PATH: process.env.PATH, CI: "true" };
  const result = spawnSync(process.execPath, [
    "node_modules/jest/bin/jest.js", "--runInBand", "--runTestsByPath", path.join(scripts, "conversations.spec.ts"),
    "--roots", scripts, "--modulePaths", path.resolve(frontend, "node_modules"), "--testMatch", "**/conversations.spec.ts",
  ], {
    cwd: frontend, env: envWithoutSecrets,
    input: JSON.stringify(conversations), encoding: "utf8", timeout: 90_000,
  });
  const match = /CONVERSATIONS_RESULT (match|blank|different) (match|blank|different)/.exec(result.stdout + result.stderr);
  if (!match) {
    return { ok: false, blankReply: false, detail: "Cannot run Conversations. Check SENTRY_FRONTEND_DIR and its Jest dependencies." };
  }
  const [, prompt, reply] = match;
  return {
    ok: result.status === 0 && prompt === "match" && reply === "match",
    blankReply: result.status === 0 && prompt === "match" && reply === "blank",
    detail: `Parsed prompt: ${prompt}, final reply: ${reply}${result.status === 0 ? "" : " (replay failed)"}`,
  };
}
