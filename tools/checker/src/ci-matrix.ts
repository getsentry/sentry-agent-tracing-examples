import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { ledgerDir, ledgerPath } from "./ledger/entries.ts";
import { discoverCells, repoRootDir } from "./manifest.ts";

const budgets: Record<string, number> = {
  "channel-bot/js-eve": 1,
  "background/js-flue": 0.12,
  "chat/js-ai-sdk": 0.12,
  "coding-factory/js-pi-durable": 0.25,
};

function gitFiles(...args: string[]) {
  return execFileSync("git", args, { cwd: repoRootDir(), encoding: "utf8" }).split("\0").filter(Boolean);
}

function matrix() {
  const latest = process.argv[2] === "latest";
  const { GITHUB_EVENT_NAME: event, GITHUB_BASE_REF, BEFORE_SHA, INPUT_MODE, INPUT_CELL } = process.env;
  const manual = !latest && event === "workflow_dispatch";
  const live = !latest && (event === "schedule" || (manual && INPUT_MODE === "live"));
  const requested = manual ? INPUT_CELL?.trim().replace(/\/+$/, "") : undefined;
  const base = event === "pull_request" ? `origin/${GITHUB_BASE_REF}` : undefined;
  const before = event === "push" && BEFORE_SHA && !/^0+$/.test(BEFORE_SHA) ? BEFORE_SHA : undefined;
  const files = base || before ? gitFiles("diff", "--name-only", "-z", `${base ?? before}...HEAD`) : [];
  const shared = !files.length || files.some(file =>
    (file.startsWith("tools/checker/") && !file.startsWith(ledgerDir)) ||
    file.startsWith(".github/actions/") ||
    file === "docs/system/contracts.md" || file === ".github/workflows/cells.yml");
  const baseline = base ?? (manual && !live ? "origin/main" : undefined);
  const existing = baseline
    ? new Set(gitFiles("ls-tree", "-rz", "--name-only", baseline, "--", "examples"))
    : undefined;

  const cells = discoverCells().filter(cell => cell.relPath.startsWith("examples/"));
  const selected = cells.filter(({ id, relPath, manifest }) => {
    if (requested) return id === requested || relPath === requested;
    // Live-only examples may contact real external services. Never select them on a schedule.
    if (latest || live) return manifest.ci === "emulated";
    return shared || files.some(file => file === ledgerPath(id) || file.startsWith(`${relPath}/`));
  });
  if (requested && !selected.length) {
    throw new Error(`Unknown cell "${requested}". Available: ${cells.map(c => c.id).join(", ")}`);
  }
  return {
    matrix: selected.map(({ id, relPath, manifest }) => ({
      id, path: relPath, column: manifest.column, ci: manifest.ci,
      shared_mcp: manifest.mcpClient === "shared",
      project: manifest.sentryProject,
      max_cost: budgets[id] ?? 0.03,
      is_new: existing !== undefined && !existing.has(`${relPath}/example.yaml`),
    })),
    has_cells: selected.length > 0,
    run_checker_tests: !latest && !live && (shared || files.some(f => f.startsWith("examples/chat/js-ai-sdk/"))),
    run_mode: live ? "live" : "emulated",
  };
}

const output = matrix();
if (process.env.GITHUB_OUTPUT) {
  for (const [key, value] of Object.entries(output)) {
    appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${typeof value === "string" ? value : JSON.stringify(value)}\n`);
  }
} else {
  console.log(JSON.stringify(output, null, 2));
}
