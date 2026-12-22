import fs from "node:fs";
import path from "node:path";
import type { ScenarioEvaluation } from "../evaluator/types.ts";
import {
  discoverCells,
  readLockedSdkVersion,
  repoRootDir,
  type DiscoveredCell,
} from "../manifest.ts";
import { lintCell, type CellLintResult } from "./lint.ts";
import type { LedgerClass, LedgerEntry } from "./entries.ts";

interface CellReportRow {
  cell: string;
  relPath: string;
  sdk: string;
  sdkVersion: string;
  frameworkHook: string;
  itemsTotal: number;
  itemsByClass: Record<LedgerClass, number>;
  linesByClass: Record<LedgerClass, number>;
  appLines: number;
  gapLines: number;
  checksPassed: number | null;
  expectedFailures: number;
}

function frameworkHookForCell(cell: DiscoveredCell): string {
  const { framework, column, sdk } = cell.manifest;
  if (sdk === "@sentry/nextjs") return "yes (`withSentryConfig`)";
  if (sdk === "@sentry/cloudflare") return "yes (`withSentry`)";
  if (framework === "eve") return "yes (`eveInstrumentation`)";
  if (framework === "flue") return "yes (`createFlueInstrumentation`)";
  if (column === "laravel") return "yes (`sentry:publish`)";
  return "no";
}

function parsePriorChecksPassed(existingCsv: string | undefined): Map<string, number> {
  const prior = new Map<string, number>();
  if (!existingCsv) return prior;
  const lines = existingCsv.trimEnd().split(/\r?\n/).filter(Boolean).slice(1);
  for (const line of lines) {
    const cols = line.split(",");
    if (cols.length >= 13 && cols[12] !== "" && /^\d+$/.test(cols[12])) {
      prior.set(`${cols[1]}@${cols[3]}`, Number(cols[12]));
    }
  }
  return prior;
}

function readObservedChecksPassed(
  repoRoot: string,
  cell: DiscoveredCell,
  sdkVersion: string,
  priorChecks: Map<string, number>,
): {
  checksPassed: number | null;
  expectedFailures: number;
} {
  const expectedFailures = cell.manifest.expectedFailures.length;
  const summaryPath = path.join(repoRoot, "runs", cell.relPath, "summary.json");
  if (fs.existsSync(summaryPath)) {
    const summary = JSON.parse(fs.readFileSync(summaryPath, "utf8")) as {
      sdkVersion?: string;
      mode?: string;
      fullRun?: boolean;
      scenarios?: ScenarioEvaluation[];
    };
    const scenarios = summary.scenarios ?? [];
    const validMode = summary.mode === "emulated" || summary.mode === "live" ? summary.mode : undefined;
    const expectedScenarioNames = validMode
      ? Object.entries(cell.manifest.scenarios)
          .filter(([, spec]) => !spec.modes || spec.modes.includes(validMode))
          .map(([name]) => name)
      : [];
    const seenScenarios = new Set(scenarios.map((s) => s.scenario));
    const coversAllRunnableScenarios =
      Boolean(validMode) &&
      summary.fullRun === true &&
      expectedScenarioNames.length > 0 &&
      expectedScenarioNames.every((name) => seenScenarios.has(name));
    if (
      coversAllRunnableScenarios &&
      scenarios.length > 0 &&
      (!summary.sdkVersion || summary.sdkVersion === sdkVersion)
    ) {
      const seenPass = new Set<string>();
      const seenNotPassed = new Set<string>();
      for (const s of scenarios) {
        for (const c of s.checks) {
          if (c.level !== "required" || c.id.startsWith("request-")) continue;
          if (c.status === "pass") seenPass.add(c.id);
          else if (c.status === "fail" || c.status === "inconclusive") seenNotPassed.add(c.id);
        }
      }
      let count = 0;
      for (const id of seenPass) {
        if (!seenNotPassed.has(id)) count++;
      }
      return { checksPassed: count, expectedFailures };
    }
  }

  const cached = priorChecks.get(`${cell.id}@${sdkVersion}`);
  return {
    checksPassed: cached ?? null,
    expectedFailures,
  };
}

function buildCellRow(
  repoRoot: string,
  cell: DiscoveredCell,
  lint: CellLintResult,
  priorChecks: Map<string, number>,
): CellReportRow {
  const itemsByClass: Record<LedgerClass, number> = {
    app: 0,
    sdk: 0,
    framework: 0,
    product: 0,
  };
  const lineSetsByClass: Record<LedgerClass, Set<string>> = {
    app: new Set(),
    sdk: new Set(),
    framework: new Set(),
    product: new Set(),
  };

  for (const entry of lint.entries) {
    itemsByClass[entry.class]++;
    const covered = lint.coveredLinesByEntry.get(entry.id) ?? [];
    for (const loc of covered) {
      lineSetsByClass[entry.class].add(`${loc.file}:${loc.line}`);
    }
  }

  const linesByClass: Record<LedgerClass, number> = {
    app: lineSetsByClass.app.size,
    sdk: lineSetsByClass.sdk.size,
    framework: lineSetsByClass.framework.size,
    product: lineSetsByClass.product.size,
  };

  const sdkVersion = readLockedSdkVersion(cell.absPath, cell.manifest) ?? "unknown";
  const { checksPassed, expectedFailures } = readObservedChecksPassed(
    repoRoot,
    cell,
    sdkVersion,
    priorChecks,
  );

  return {
    cell: cell.id,
    relPath: cell.relPath,
    sdk: cell.manifest.sdk,
    sdkVersion,
    frameworkHook: frameworkHookForCell(cell),
    itemsTotal: lint.entries.length,
    itemsByClass,
    linesByClass,
    appLines: lint.totalUniqueAppLines,
    gapLines: lint.totalUniqueGapLines,
    checksPassed,
    expectedFailures,
  };
}

function renderLedgerTableMarkdown(rows: CellReportRow[]): string {
  const lines: string[] = [
    "<!-- Generated by `pnpm --dir tools/checker ledger report`. Do not edit by hand. -->",
    "# Manual-instrumentation ledger table",
    "",
    "Summary across every enrolled cell. **Gap lines** counts unique non-blank, non-comment code lines covered by `sdk`, `framework`, or `product` markers.",
    "",
    "| Cell | SDK | Version | Framework hook | Gap lines | App lines | Items (app / sdk / framework / product) | Checks passed | Expected failures |",
    "| --- | --- | --- | --- | ---: | ---: | --- | ---: | ---: |",
  ];

  for (const r of rows) {
    const itemsSummary = `${r.itemsTotal} (${r.itemsByClass.app} / ${r.itemsByClass.sdk} / ${r.itemsByClass.framework} / ${r.itemsByClass.product})`;
    lines.push(
      `| [\`${r.cell}\`](../../${r.relPath}/) | \`${r.sdk}\` | \`${r.sdkVersion}\` | ${r.frameworkHook} | ${r.gapLines} | ${r.appLines} | ${itemsSummary} | ${r.checksPassed ?? "—"} | ${r.expectedFailures} |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}

function renderDecisionsMarkdown(
  entriesByCell: Array<{ cell: DiscoveredCell; entries: LedgerEntry[] }>,
): string {
  const lines: string[] = [
    "<!-- Generated by `pnpm --dir tools/checker ledger report`. Do not edit by hand. -->",
    "# Product decisions from cell ledgers",
    "",
    "All `class: product` ledger entries grouped by entry id and affected cells.",
    "",
  ];

  const grouped = new Map<
    string,
    Array<{ cell: string; entry: LedgerEntry }>
  >();

  for (const { cell, entries } of entriesByCell) {
    for (const entry of entries) {
      if (entry.class !== "product") continue;
      let list = grouped.get(entry.id);
      if (!list) {
        list = [];
        grouped.set(entry.id, list);
      }
      list.push({ cell: cell.id, entry });
    }
  }

  if (grouped.size === 0) {
    lines.push("No `product` ledger entries recorded yet.");
    lines.push("");
    return lines.join("\n");
  }

  lines.push("| Decision / Entry | Status | Owner | Cells affected | Summary | Tracking |");
  lines.push("| --- | --- | --- | --- | --- | --- |");

  for (const [id, items] of [...grouped.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const first = items[0].entry;
    const cells = items.map((i) => `\`${i.cell}\``).join(", ");
    const tracking = first.tracking ? `\`${first.tracking}\`` : "—";
    const summary = `${first.what} (${first.why})`.replaceAll("|", "\\|");
    lines.push(
      `| \`${id}\` | ${first.status} | \`${first.owner}\` | ${cells} | ${summary} | ${tracking} |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}

const METRICS_HEADER =
  "date,cell,sdk,sdk_version,framework_hook,items_total,items_app,items_sdk,items_framework,items_product,app_lines,gap_lines,checks_passed,expected_failures";

function formatMetricsRow(date: string, r: CellReportRow): string {
  return [
    date,
    r.cell,
    r.sdk,
    r.sdkVersion,
    r.frameworkHook.startsWith("yes") ? "yes" : "no",
    r.itemsTotal,
    r.itemsByClass.app,
    r.itemsByClass.sdk,
    r.itemsByClass.framework,
    r.itemsByClass.product,
    r.appLines,
    r.gapLines,
    r.checksPassed === null ? "" : r.checksPassed,
    r.expectedFailures,
  ].join(",");
}

function updateMetricsCsv(existingContent: string | undefined, rows: CellReportRow[]): string {
  const existingLines = existingContent
    ? existingContent
        .trimEnd()
        .split(/\r?\n/)
        .filter(Boolean)
    : [METRICS_HEADER];

  const dataLines = existingLines.slice(1);
  const latestIndexByCell = new Map<string, number>();
  for (let i = 0; i < dataLines.length; i++) {
    const cols = dataLines[i].split(",");
    if (cols.length >= 4) {
      latestIndexByCell.set(cols[1], i);
    }
  }

  const today = new Date().toISOString().slice(0, 10);
  const updatedLines = [...dataLines];

  for (const row of rows) {
    const prevIdx = latestIndexByCell.get(row.cell);
    if (prevIdx === undefined) {
      updatedLines.push(formatMetricsRow(today, row));
      continue;
    }
    const prevCols = updatedLines[prevIdx].split(",");
    const prevDate = prevCols[0];
    const prevVersion = prevCols[3];
    if (prevVersion !== row.sdkVersion) {
      updatedLines.push(formatMetricsRow(today, row));
    } else {
      updatedLines[prevIdx] = formatMetricsRow(prevDate, row);
    }
  }

  return `${[METRICS_HEADER, ...updatedLines].join("\n")}\n`;
}

export function runLedgerReport(options: { check?: boolean; repoRoot?: string } = {}): boolean {
  const repoRoot = options.repoRoot ?? repoRootDir();
  const cells = discoverCells(repoRoot);
  const lintResults = cells.map((c) => ({ cell: c, lint: lintCell(c, repoRoot) }));
  const systemDir = path.join(repoRoot, "docs", "system");
  const ledgerTablePath = path.join(systemDir, "ledger-table.md");
  const decisionsPath = path.join(systemDir, "decisions.md");
  const metricsPath = path.join(systemDir, "metrics.csv");

  const existingCsv = fs.existsSync(metricsPath)
    ? fs.readFileSync(metricsPath, "utf8")
    : undefined;
  const priorChecks = parsePriorChecksPassed(existingCsv);
  const rows = lintResults.map(({ cell, lint }) =>
    buildCellRow(repoRoot, cell, lint, priorChecks),
  );

  const expectedLedgerTable = renderLedgerTableMarkdown(rows);
  const expectedDecisions = renderDecisionsMarkdown(
    lintResults.map(({ cell, lint }) => ({ cell, entries: lint.entries })),
  );
  const expectedMetrics = updateMetricsCsv(existingCsv, rows);

  const outputs: Array<{ path: string; rel: string; content: string }> = [
    { path: ledgerTablePath, rel: "docs/system/ledger-table.md", content: expectedLedgerTable },
    { path: decisionsPath, rel: "docs/system/decisions.md", content: expectedDecisions },
    { path: metricsPath, rel: "docs/system/metrics.csv", content: expectedMetrics },
  ];

  if (options.check) {
    const stale: string[] = [];
    for (const out of outputs) {
      const current = fs.existsSync(out.path) ? fs.readFileSync(out.path, "utf8") : "";
      if (current !== out.content) stale.push(out.rel);
    }
    if (stale.length > 0) {
      console.error(
        `Generated ledger report files are out of date (${stale.join(", ")}). Run "pnpm --dir tools/checker ledger report".`,
      );
      return false;
    }
    console.log("Ledger reports (ledger-table.md, decisions.md, metrics.csv) are up to date.");
    return true;
  }

  for (const out of outputs) {
    fs.writeFileSync(out.path, out.content, "utf8");
    console.log(`Generated ${out.rel}.`);
  }
  return true;
}
