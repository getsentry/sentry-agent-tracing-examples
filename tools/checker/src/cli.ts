import { runContractsGenerate } from "./contracts/generate.ts";
import { syncConventions } from "./conventions/sync.ts";
import { doctorInstall, formatDoctorReport } from "./doctor.ts";
import { runLedgerLint } from "./ledger/lint.ts";
import { runLedgerReport } from "./ledger/report.ts";
import { runLedgerWatch } from "./ledger/watch.ts";
import { resolveCellDir } from "./manifest.ts";
import { checkAll, checkCell } from "./runner.ts";

function printHelp(): void {
  console.log(`Usage:
  pnpm --dir tools/checker check <cell|--all> [--scenario <name>] [--mode emulated|live] [--max-cost <usd>] [--latest] [--details]
  pnpm --dir tools/checker run doctor <cell> [--latest]
  pnpm --dir tools/checker ledger [lint [cell] | report [--check] | watch [--retest]]
  pnpm --dir tools/checker contracts generate [--check]
  pnpm --dir tools/checker conventions sync`);
}

function parseFlagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return undefined;
  return args[idx + 1];
}

async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || [cmd, ...rest].some((arg) => arg === "--help" || arg === "-h")) {
    printHelp();
    process.exit(0);
  }

  switch (cmd) {
    case "check": {
      const modeRaw = parseFlagValue(rest, "--mode") ?? "emulated";
      if (modeRaw !== "emulated" && modeRaw !== "live") {
        throw new Error(`Invalid --mode "${modeRaw}": expected emulated or live`);
      }
      const scenario = parseFlagValue(rest, "--scenario");
      const maxCostRaw = parseFlagValue(rest, "--max-cost");
      const maxCostUsd = maxCostRaw ? Number(maxCostRaw) : undefined;
      if (maxCostRaw && (!Number.isFinite(maxCostUsd) || (maxCostUsd ?? 0) <= 0)) {
        throw new Error(`Invalid --max-cost "${maxCostRaw}"`);
      }
      const latest = rest.includes("--latest");
      const details = rest.includes("--details");
      const runAll = rest.includes("--all");
      const cellArg = rest.find(
        (a, idx) =>
          !a.startsWith("--") &&
          rest[idx - 1] !== "--mode" &&
          rest[idx - 1] !== "--scenario" &&
          rest[idx - 1] !== "--max-cost",
      );

      if (runAll) {
        const summaries = await checkAll({ mode: modeRaw, maxCostUsd, latest, details });
        const allOk = summaries.every((s) => s.passed);
        if (!allOk) process.exit(1);
      } else if (cellArg) {
        const summary = await checkCell(cellArg, {
          mode: modeRaw,
          details,
          scenario,
          maxCostUsd,
          latest,
        });
        if (!summary.passed) process.exit(1);
      } else {
        throw new Error("check requires <cell> or --all");
      }
      break;
    }

    case "doctor": {
      const latest = rest.includes("--latest");
      const cellArg = rest.find((a) => !a.startsWith("--"));
      if (!cellArg) throw new Error("doctor requires <cell>");
      const cellDir = resolveCellDir(cellArg);
      const res = doctorInstall(cellDir, { latest });
      console.log(`doctor ${cellArg}: ${res.ok ? "PASS" : "FAIL"}`);
      console.log(formatDoctorReport(res));
      if (!res.ok) process.exit(1);
      break;
    }

    case "ledger": {
      const sub = rest[0];
      if (!sub) {
        const lintRes = runLedgerLint();
        if (!lintRes.ok) process.exit(1);
        const repOk = runLedgerReport();
        if (!repOk) process.exit(1);
      } else if (sub === "lint") {
        const cellArg = rest.slice(1).find((a) => !a.startsWith("--"));
        const lintRes = runLedgerLint({ cellArg });
        if (!lintRes.ok) process.exit(1);
      } else if (sub === "report") {
        const check = rest.includes("--check");
        const repOk = runLedgerReport({ check });
        if (!repOk) process.exit(1);
      } else if (sub === "watch") {
        await runLedgerWatch({ retest: rest.includes("--retest") });
      } else {
        throw new Error(`Unknown ledger subcommand "${sub}"`);
      }
      break;
    }

    case "contracts": {
      const sub = rest[0] ?? "generate";
      if (sub !== "generate") {
        throw new Error(`Unknown contracts subcommand "${sub}"`);
      }
      const check = rest.includes("--check");
      const ok = runContractsGenerate({ check });
      if (!ok) process.exit(1);
      break;
    }

    case "conventions": {
      const sub = rest[0] ?? "sync";
      if (sub !== "sync") {
        throw new Error(`Unknown conventions subcommand "${sub}"`);
      }
      const snap = await syncConventions();
      console.log(`Synced ${snap.repo}@${snap.commit.slice(0, 7)}.`);
      break;
    }

    default:
      throw new Error(`Unknown command "${cmd}"`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
