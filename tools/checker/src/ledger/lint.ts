import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { loadContracts } from "../contracts/schema.ts";
import { discoverCells, repoRootDir, resolveCellDir, type DiscoveredCell } from "../manifest.ts";
import { parseManualMarkers } from "./markers.ts";
import { scanFileSentryPatterns } from "./patterns.ts";

export type LedgerClass = "app" | "sdk" | "framework" | "product";
export type LedgerStatus =
  | "app-choice"
  | "worked-around"
  | "visible"
  | "fixed-upstream"
  | "declined"
  | "todo";

export interface LedgerEntry {
  id: string;
  what: string;
  why: string;
  class: LedgerClass;
  owner: string;
  tracking?: string;
  status: LedgerStatus;
  checks: string[];
  since: string;
}

export interface CellLintResult {
  cell: string;
  ok: boolean;
  errors: string[];
  warnings: string[];
  entries: LedgerEntry[];
  coveredLinesByEntry: Map<string, Array<{ file: string; line: number }>>;
  totalUniqueAppLines: number;
  totalUniqueGapLines: number;
}

const VALID_CLASSES = new Set<string>(["app", "sdk", "framework", "product"]);
const VALID_STATUSES = new Set<string>([
  "app-choice",
  "worked-around",
  "visible",
  "fixed-upstream",
  "declined",
  "todo",
]);
const KNOWN_OWNERS = new Set<string>([
  "this-repo",
  "sentry-javascript",
  "sentry-python",
  "sentry-laravel",
  "sentry-php",
  "sentry-go",
  "sentry-rust",
  "sentry-conventions",
  "sentry-product",
  "sentry-docs",
]);

const IGNORED_DIRS = new Set([
  "node_modules",
  ".next",
  ".output",
  ".eve",
  "dist",
  "build",
  ".git",
  "runs",
  "__pycache__",
  ".venv",
  "vendor",
  "target",
]);

function isValidOwner(owner: string): boolean {
  if (KNOWN_OWNERS.has(owner)) return true;
  return /^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i.test(owner);
}

function collectLintableFiles(cellDir: string, column: string): string[] {
  const out: string[] = [];
  const exts =
    column === "js"
      ? /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/
      : column === "python"
        ? /\.py$/
        : column === "laravel" || column === "php"
          ? /\.(php|blade\.php)$|^\.env\.example$/
          : column === "go"
            ? /\.go$/
            : /\.rs$|^collector\.yaml$/;

  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (exts.test(entry.name) && !entry.name.endsWith(".test.ts")) {
        out.push(full);
      }
    }
  };
  walk(cellDir);
  return out.sort();
}

export function loadSentryManualYaml(cellDir: string): LedgerEntry[] {
  const ledgerPath = path.join(cellDir, "sentry-manual.yaml");
  if (!fs.existsSync(ledgerPath)) {
    throw new Error(`Missing ${ledgerPath}`);
  }
  const parsed = YAML.parse(fs.readFileSync(ledgerPath, "utf8"));
  if (parsed === null || parsed === undefined) return [];
  if (!Array.isArray(parsed)) {
    throw new Error(`Invalid ${ledgerPath}: expected YAML array of ledger entries`);
  }
  return parsed.map((raw) => {
    const obj = raw as Record<string, unknown>;
    return {
      id: typeof obj.id === "string" ? obj.id : "",
      what: typeof obj.what === "string" ? obj.what : "",
      why: typeof obj.why === "string" ? obj.why : "",
      class: (typeof obj.class === "string" ? obj.class : "") as LedgerClass,
      owner: typeof obj.owner === "string" ? obj.owner : "",
      ...(typeof obj.tracking === "string" ? { tracking: obj.tracking } : {}),
      status: (typeof obj.status === "string" ? obj.status : "") as LedgerStatus,
      checks: Array.isArray(obj.checks) ? obj.checks.map(String) : [],
      since:
        obj.since instanceof Date
          ? obj.since.toISOString().slice(0, 10)
          : typeof obj.since === "string"
            ? obj.since
            : "",
    };
  });
}

export function lintCell(cell: DiscoveredCell, repoRoot = repoRootDir()): CellLintResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const contracts = loadContracts();
  const patches = path.join(repoRoot, "tools/checker/ledger/without", cell.id);
  if (fs.existsSync(patches)) {
    for (const patch of fs.readdirSync(patches).filter(name => name.endsWith(".patch"))) {
      const check = spawnSync("git", [
        "apply", "--check", "--no-index", `--directory=examples/${cell.id}`, path.join(patches, patch),
      ], { cwd: repoRoot, encoding: "utf8" });
      if (check.status !== 0) errors.push(`Regenerate tools/checker/ledger/without/${cell.id}/${patch} against the current example. ${check.stderr?.trim() || check.error?.message}`);
    }
  }

  let entries: LedgerEntry[] = [];
  try {
    entries = loadSentryManualYaml(cell.absPath);
  } catch (error) {
    return {
      cell: cell.id,
      ok: false,
      errors: [error instanceof Error ? error.message : String(error)],
      warnings: [],
      entries: [],
      coveredLinesByEntry: new Map(),
      totalUniqueAppLines: 0,
      totalUniqueGapLines: 0,
    };
  }

  const entryById = new Map<string, LedgerEntry>();
  for (let idx = 0; idx < entries.length; idx++) {
    const e = entries[idx];
    const prefix = `${cell.relPath}/sentry-manual.yaml[${idx}] (${e.id || "unnamed"})`;
    if (!e.id || !/^[a-z0-9][a-z0-9-]*$/.test(e.id)) {
      errors.push(`${prefix}: invalid or missing kebab-case id`);
    } else if (entryById.has(e.id)) {
      errors.push(`${prefix}: duplicate ledger id "${e.id}"`);
    } else {
      entryById.set(e.id, e);
    }
    if (!e.what) errors.push(`${prefix}: missing "what"`);
    if (!e.why) errors.push(`${prefix}: missing "why"`);
    if (!VALID_CLASSES.has(e.class)) {
      errors.push(`${prefix}: invalid class "${e.class}"`);
    }
    if (!e.owner || !isValidOwner(e.owner)) {
      errors.push(`${prefix}: invalid owner "${e.owner}"`);
    }
    if (!VALID_STATUSES.has(e.status)) {
      errors.push(`${prefix}: invalid status "${e.status}"`);
    }
    if (!e.since) errors.push(`${prefix}: missing "since"`);
    if (!Array.isArray(e.checks) || e.checks.length === 0) {
      errors.push(`${prefix}: "checks" must be a non-empty list`);
    } else {
      for (const checkId of e.checks) {
        if (!contracts.allCheckIds.has(checkId)) {
          errors.push(`${prefix}: unknown check id "${checkId}"`);
        }
      }
    }

    if (e.class === "app" && e.status !== "app-choice" && e.status !== "todo") {
      errors.push(`${prefix}: class "app" entries must have status "app-choice"`);
    }
    if (e.class !== "app" && e.status === "app-choice") {
      errors.push(`${prefix}: status "app-choice" is only valid for class "app"`);
    }
    if (e.class !== "app" && e.status !== "todo") {
      if (!e.tracking) {
        errors.push(`${prefix}: non-app entry requires "tracking" link or draft:<path>`);
      } else if (e.tracking.startsWith("draft:")) {
        const draftRel = e.tracking.slice("draft:".length);
        if (!fs.existsSync(path.join(repoRoot, draftRel))) {
          errors.push(`${prefix}: tracking draft file does not exist: ${draftRel}`);
        }
      }
    }
    if (e.status === "todo") {
      warnings.push(`${prefix}: status is "todo" (must be resolved before closing wave)`);
    }
  }

  // Scan all files for markers and Sentry patterns.
  const baselineSet = new Set(
    cell.manifest.baseline.map((b) => b.replaceAll(path.sep, "/")),
  );
  const files = collectLintableFiles(cell.absPath, cell.manifest.column);
  const coveredLinesByEntry = new Map<string, Array<{ file: string; line: number }>>();
  const uniqueGapLineKeys = new Set<string>();
  const uniqueAppLineKeys = new Set<string>();

  for (const absFile of files) {
    const relFromCell = path.relative(cell.absPath, absFile).replaceAll(path.sep, "/");
    const relFromRepo = path.relative(repoRoot, absFile).replaceAll(path.sep, "/");
    const content = fs.readFileSync(absFile, "utf8");
    const markers = parseManualMarkers(content, { column: relFromCell.endsWith(".yaml") ? undefined : cell.manifest.column });

    // Rule 2: every marker id exists in ledger
    for (const { line: lineNum, id } of markers.markerOccurrences) {
      if (!entryById.has(id)) {
        errors.push(
          `${relFromRepo}:${lineNum}: marker "sentry-manual: ${id}" has no entry in sentry-manual.yaml`,
        );
      }
    }

    // Track covered code lines per entry & class
    for (const [id, lineNums] of markers.idToCodeLines.entries()) {
      let arr = coveredLinesByEntry.get(id);
      if (!arr) {
        arr = [];
        coveredLinesByEntry.set(id, arr);
      }
      for (const ln of lineNums) {
        arr.push({ file: relFromCell, line: ln });
        const entry = entryById.get(id);
        const lineKey = `${relFromCell}:${ln}`;
        if (entry?.class === "app") {
          uniqueAppLineKeys.add(lineKey);
        } else if (entry) {
          uniqueGapLineKeys.add(lineKey);
        }
      }
    }

    // Rule 1: unmarked Sentry pattern
    const hits = scanFileSentryPatterns({
      column: cell.manifest.column,
      framework: cell.manifest.framework,
      sdk: cell.manifest.sdk,
      relPath: relFromCell,
      content,
      isBaselineFile: baselineSet.has(relFromCell),
    });
    for (const hit of hits) {
      const covered = markers.lineToIds.get(hit.line);
      if (!covered || covered.size === 0) {
        errors.push(
          `${relFromRepo}:${hit.line}: unmarked Sentry pattern (${hit.pattern}): ${hit.snippet}`,
        );
      }
    }
  }

  // Rule 3: ledger entries without markers must be `visible` (or `todo` while in progress)
  for (const e of entries) {
    const covered = coveredLinesByEntry.get(e.id) ?? [];
    if (covered.length === 0 && e.status !== "visible" && e.status !== "todo") {
      errors.push(
        `${cell.relPath}/sentry-manual.yaml: entry "${e.id}" has status "${e.status}" but no markers in code (use status: visible if there is no code)`,
      );
    }
  }

  // Rule 4: expected-failures must point to a `visible` ledger entry
  for (const ef of cell.manifest.expectedFailures) {
    const entry = entryById.get(ef.ledger);
    if (!entry) {
      errors.push(
        `${cell.relPath}/example.yaml: expected-failure "${ef.check}" references unknown ledger id "${ef.ledger}"`,
      );
    } else if (entry.status !== "visible") {
      errors.push(
        `${cell.relPath}/example.yaml: expected-failure "${ef.check}" references ledger "${ef.ledger}" whose status is "${entry.status}" (must be "visible")`,
      );
    }
  }

  // Avoid double counting lines covered by both app & gap entries under appLines
  let totalUniqueAppLines = 0;
  for (const k of uniqueAppLineKeys) {
    if (!uniqueGapLineKeys.has(k)) totalUniqueAppLines++;
  }

  return {
    cell: cell.id,
    ok: errors.length === 0,
    errors,
    warnings,
    entries,
    coveredLinesByEntry,
    totalUniqueAppLines,
    totalUniqueGapLines: uniqueGapLineKeys.size,
  };
}

export function runLedgerLint(options: { cellArg?: string; repoRoot?: string } = {}): {
  ok: boolean;
  results: CellLintResult[];
} {
  const repoRoot = options.repoRoot ?? repoRootDir();
  let cells: DiscoveredCell[];
  if (options.cellArg) {
    const dir = resolveCellDir(options.cellArg, repoRoot);
    const all = discoverCells(repoRoot);
    const match = all.find((c) => c.absPath === dir);
    if (!match) {
      throw new Error(`Cell "${options.cellArg}" not found in discovered cells.`);
    }
    cells = [match];
  } else {
    cells = discoverCells(repoRoot);
  }

  if (cells.length === 0) {
    console.log("No cells with example.yaml found; ledger lint passed.");
    return { ok: true, results: [] };
  }

  const results = cells.map((c) => lintCell(c, repoRoot));
  for (const res of results) {
    for (const w of res.warnings) {
      console.warn(`WARN  ${w}`);
    }
    for (const err of res.errors) {
      console.error(`ERROR ${err}`);
    }
  }
  const ok = results.every((r) => r.ok);
  console.log(
    `ledger lint: ${ok ? "PASS" : "FAIL"} (${results.length} cell(s), ${results.reduce((s, r) => s + r.errors.length, 0)} error(s))`,
  );
  return { ok, results };
}
