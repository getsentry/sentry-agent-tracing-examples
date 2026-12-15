import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";
import type { CapturedSpan } from "./receiver/types.ts";
import { buildSpanTree, isAgentSpan, nearestAncestor } from "./evaluator/tree.ts";

export interface ExpectedTurn {
  id: string;
  prompt: string;
  reply: string;
}

type Row = Record<string, unknown>;

// Only compare the planner's own input and output. A delegate can repeat the question
// or supply part of the answer even when the planner's response is missing.
export function conversationTurn(spans: CapturedSpan[], rows: Row[], turn: ExpectedTurn) {
  const tree = buildSpanTree(spans, [], []);
  const roots = tree.spans.filter(s => isAgentSpan(s) && !nearestAncestor(s, tree.byKey, isAgentSpan));
  if (roots.length !== 1) return undefined;
  const root = roots[0];
  const row = rows.find(s => s.trace === root.trace_id && s.id === root.span_id && s["gen_ai.conversation.id"] === turn.id);
  if (!row) return undefined;
  return {
    prompt: matches(row["gen_ai.input.messages"], "user", turn.prompt),
    reply: matches(row["gen_ai.output.messages"], "assistant", turn.reply),
  };
}

function matches(raw: unknown, role: string, digest: string) {
  const same = (v: unknown) => typeof v === "string" && createHash("sha256").update(v).digest("hex") === digest;
  if (same(raw)) return true;
  let value = raw;
  if (typeof raw === "string") {
    try { value = JSON.parse(raw); } catch { return false; }
  }
  if (value && typeof value === "object" && "text" in value) return same(value.text);
  if (!Array.isArray(value)) return false;
  const message = value.findLast(m => m?.role === role);
  if (typeof message?.content === "string") return same(message.content);
  if (!Array.isArray(message?.parts)) return false;
  const parts = message.parts.filter((p: Row) => p?.type === "text");
  return parts.length === 1 && same(parts[0].content);
}

// Keep the frontend and all its dependencies in a separate Sentry checkout.
// Only hand the parser this synthetic turn. Never forward credentials or print Jest output.
export function replayConversation(frontend: string, spans: Row[], turn: ExpectedTurn) {
  const scripts = path.resolve(import.meta.dirname, "../scripts");
  const result = spawnSync(process.execPath, [
    "node_modules/jest/bin/jest.js", "--runInBand", "--runTestsByPath", path.join(scripts, "conversations.spec.ts"),
    "--roots", scripts, "--modulePaths", path.resolve(frontend, "node_modules"), "--testMatch", "**/conversations.spec.ts",
  ], {
    cwd: frontend, env: { PATH: process.env.PATH, CI: "true" },
    input: JSON.stringify({ spans, turn }), encoding: "utf8", timeout: 90_000,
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
