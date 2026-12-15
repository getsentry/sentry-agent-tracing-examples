import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { checkerRootDir } from "../conventions/sync.ts";

export type CheckLevel = "required" | "pending" | "advice" | string;

export interface ContractCheckDef {
  id: string;
  level: CheckLevel;
  passesWhen: string;
  hosted?: "required" | "required-for-tasks";
}

export interface TermDef {
  term: string;
  definition: string;
}

export interface LabelMeaningDef {
  name: string;
  meaning: string;
}

export interface SharedContract {
  version: number;
  conventionsVersion: string;
  intro: string;
  terms: TermDef[];
  results: LabelMeaningDef[];
  levels: LabelMeaningDef[];
  observations: ContractCheckDef[];
  checks: ContractCheckDef[];
}

export interface RowScenarioDef {
  name: string;
  description: string;
  modes?: string[];
}

export interface RowContract {
  id: string;
  title: string;
  summary?: string;
  entry: string;
  entryDescription: string;
  scenarios: RowScenarioDef[];
  conversationBoundary: string;
  turnJoinAttribute?: string;
  checks: ContractCheckDef[];
}

export interface LoadedContracts {
  shared: SharedContract;
  rows: RowContract[];
  rowsById: Map<string, RowContract>;
  allCheckIds: Set<string>;
}

export const CANONICAL_ROW_ORDER = [
  "chat",
  "multi-agent",
  "background",
  "channel-bot",
  "rag",
  "mcp",
  "classifier",
  "coding-factory",
] as const;

export const PRIVACY_CHECK_IDS = [
  "content-off-keeps-spans",
  "content-on-elsewhere",
  "seeded-values-absent",
  "opted-out-sends-nothing",
  "opted-in-sends",
  "user-id-pseudonymous",
  "server-scrubbing",
] as const;

function assertNonEmptyString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`Invalid contract field ${label}: expected non-empty string`);
  }
  return value;
}

function parseChecks(raw: unknown, context: string): ContractCheckDef[] {
  if (!Array.isArray(raw)) {
    throw new Error(`Invalid ${context}.checks: expected array`);
  }
  return raw.map((item, idx) => {
    if (!item || typeof item !== "object") {
      throw new Error(`Invalid ${context}.checks[${idx}]`);
    }
    const obj = item as Record<string, unknown>;
    const { hosted } = obj;
    if (hosted !== undefined && hosted !== "required" && hosted !== "required-for-tasks") {
      throw new Error(`Invalid hosted policy for ${context}.checks[${idx}]`);
    }
    return {
      hosted,
      id: assertNonEmptyString(obj.id, `${context}.checks[${idx}].id`),
      level: assertNonEmptyString(obj.level, `${context}.checks[${idx}].level`),
      passesWhen: assertNonEmptyString(obj.passesWhen, `${context}.checks[${idx}].passesWhen`),
    };
  });
}

export function normalizeCheckLevel(level: string): "required" | "pending" | "advice" {
  if (level.startsWith("required")) return "required";
  if (level.startsWith("pending")) return "pending";
  if (level.startsWith("advice")) return "advice";
  throw new Error(`Unknown contract check level: ${level}`);
}

export function loadContracts(rootDir = checkerRootDir()): LoadedContracts {
  const contractsDir = path.join(rootDir, "contracts");
  const sharedPath = path.join(contractsDir, "shared.yaml");
  const rawShared = YAML.parse(fs.readFileSync(sharedPath, "utf8")) as Record<string, unknown>;

  const shared: SharedContract = {
    version: Number(rawShared.version ?? 1),
    conventionsVersion: assertNonEmptyString(rawShared.conventionsVersion, "shared.conventionsVersion"),
    intro: assertNonEmptyString(rawShared.intro, "shared.intro"),
    terms: (rawShared.terms as TermDef[]) ?? [],
    results: (rawShared.results as LabelMeaningDef[]) ?? [],
    levels: (rawShared.levels as LabelMeaningDef[]) ?? [],
    checks: parseChecks(rawShared.checks, "shared"),
    observations: parseChecks(rawShared.observations, "observations"),
  };

  const rowsDir = path.join(contractsDir, "rows");
  const files = fs.readdirSync(rowsDir).filter((name) => name.endsWith(".yaml"));
  const rows: RowContract[] = [];
  const rowsById = new Map<string, RowContract>();

  const orderIndex = new Map<string, number>(
    CANONICAL_ROW_ORDER.map((id, idx) => [id, idx]),
  );

  files.sort((a, b) => {
    const idA = a.replace(/\.yaml$/, "");
    const idB = b.replace(/\.yaml$/, "");
    const ia = orderIndex.get(idA) ?? Number.MAX_SAFE_INTEGER;
    const ib = orderIndex.get(idB) ?? Number.MAX_SAFE_INTEGER;
    return ia !== ib ? ia - ib : idA.localeCompare(idB);
  });

  for (const file of files) {
    const rowPath = path.join(rowsDir, file);
    const rawRow = YAML.parse(fs.readFileSync(rowPath, "utf8")) as Record<string, unknown>;
    const id = assertNonEmptyString(rawRow.id, `${file}.id`);
    const scenarios = Array.isArray(rawRow.scenarios)
      ? rawRow.scenarios.map((s, idx) => {
          const rec = s as Record<string, unknown>;
          return {
            name: assertNonEmptyString(rec.name, `${file}.scenarios[${idx}].name`),
            description: assertNonEmptyString(rec.description, `${file}.scenarios[${idx}].description`),
            ...(Array.isArray(rec.modes) ? { modes: rec.modes.map(String) } : {}),
          };
        })
      : [];

    const row: RowContract = {
      id,
      title: assertNonEmptyString(rawRow.title, `${file}.title`),
      ...(typeof rawRow.summary === "string" ? { summary: rawRow.summary } : {}),
      entry: assertNonEmptyString(rawRow.entry, `${file}.entry`),
      entryDescription: assertNonEmptyString(rawRow.entryDescription, `${file}.entryDescription`),
      scenarios,
      conversationBoundary: assertNonEmptyString(rawRow.conversationBoundary, `${file}.conversationBoundary`),
      ...(typeof rawRow.turnJoinAttribute === "string"
        ? { turnJoinAttribute: rawRow.turnJoinAttribute }
        : {}),
      checks: parseChecks(rawRow.checks, file),
    };
    rows.push(row);
    rowsById.set(row.id, row);
  }

  const allCheckIds = new Set<string>();
  for (const c of [...shared.checks, ...shared.observations]) allCheckIds.add(c.id);
  for (const r of rows) {
    for (const c of r.checks) allCheckIds.add(c.id);
  }
  for (const p of PRIVACY_CHECK_IDS) allCheckIds.add(p);

  return { shared, rows, rowsById, allCheckIds };
}
