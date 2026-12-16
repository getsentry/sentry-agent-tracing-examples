import fs from "node:fs";
import type { ExampleManifest, ScenarioSpec } from "./manifest.ts";
import { isProviderErrorScenario } from "./evaluator/tree.ts";

type ToolCall = { name: string; failed: boolean };
export type Turn = { kind: "turn"; tools?: ToolCall[]; id?: string; group?: string; block?: string; prompt: string; reply: string };
export type Decision = { kind: "decision"; id?: string; choice: string | null };
export type Task = { kind: "task"; tools?: ToolCall[]; id?: string; agents: string[] };
export type Observation = Turn | Decision | Task | { kind: "private" } | { kind: "error" } | { kind: "tool-error"; tools: ToolCall[] };

export function contentDisabled(manifest: ExampleManifest, scenario: string) {
  return manifest.privacy.some(p => p.off === scenario &&
    !["secrets-in-mcp-arguments", "pii-redaction", "redact-retrieved-records"].includes(p.pattern));
}

export function evidenceKind(manifest: ExampleManifest, scenario: string): Observation["kind"] {
  if (manifest.scenarios[scenario]?.outcome === "tool-error") return "tool-error";
  if (isProviderErrorScenario(scenario)) return "error";
  return contentDisabled(manifest, scenario) ? "private" : manifest.evidence;
}

const fields = {
  turn: ["prompt", "reply", "id", "group", "block", "tools"],
  decision: ["choice", "id"],
  task: ["agents", "id", "tools"],
  private: [],
  error: [],
  "tool-error": ["tools"],
} satisfies Record<Observation["kind"], string[]>;

function valid(row: Record<string, unknown>, kind: Observation["kind"], manifest: ExampleManifest): boolean {
  const key = (value: unknown) => typeof value === "string" && value.trim().length > 0;
  const digest = (value: unknown) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
  const allowed: string[] = fields[kind];
  if (!row || row.kind !== kind || Object.keys(row).some(k => k !== "kind" && !allowed.includes(k))) return false;
  if (row.id !== undefined && !key(row.id)) return false;
  if (kind === "task" || kind === "turn" || kind === "tool-error") {
    if (manifest.tools) {
      if (!Array.isArray(row.tools) || !row.tools.length || !row.tools.every(call =>
        key(call?.name) && typeof call.failed === "boolean" && Object.keys(call).length === 2)) return false;
    } else if (row.tools !== undefined) return false;
  }
  switch (kind) {
    case "tool-error": return Array.isArray(row.tools) && row.tools.some(call => call.failed);
    case "turn": return digest(row.prompt) && digest(row.reply) &&
      (row.block === undefined || (typeof row.block === "string" && /^[a-z_]+$/.test(row.block))) && (row.group === undefined || key(row.group));
    case "task": return Array.isArray(row.agents) && row.agents.length > 0 &&
      row.agents.every(a => manifest.agents.includes(a)) && new Set(row.agents).size === row.agents.length;
    case "decision": return row.choice === null || key(row.choice);
    case "private": case "error": return true;
  }
}

export type Evidence = { records: Observation[]; problem?: string };

export function readEvidence(file: string, manifest: ExampleManifest, scenario: ScenarioSpec): Evidence {
  const kind = evidenceKind(manifest, scenario.name);
  try {
    const lines = fs.readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean);
    if (lines.length !== scenario.turns) {
      return { records: [], problem: `Expected ${scenario.turns} ${kind} records, received ${lines.length}.` };
    }
    const records = lines.map(line => JSON.parse(line));
    for (const [i, record] of records.entries()) {
      if (!valid(record, kind, manifest) || (kind === "turn" && lines.length > 1 && !record.id && !record.group)) {
        return { records: [], problem: `Invalid ${kind} record at line ${i + 1}.` };
      }
    }
    return { records };
  } catch {
    return { records: [], problem: `Missing or unreadable ${kind} evidence.` };
  }
}
