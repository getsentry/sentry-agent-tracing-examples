import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import YAML from "yaml";
import { isAgentSpan, isDecideSpan, isErrorStatus, isModelCallSpan, isToolSpan } from "../evaluator/tree.ts";
import { loadExampleManifest, readInstalledSdkVersion, type ExampleManifest } from "../manifest.ts";
import type { CaptureLine } from "../receiver/types.ts";
import { ledgerPath } from "./entries.ts";
import { lintCell } from "./lint.ts";
import type { FixUse } from "./watch.ts";

export type Probe =
  | { cell: string; scenario: string; check: "current-instructions" | "function-id" }
  | { cell: string; check: "invalid-photo" };
type Candidate = { cell: string; version: string; checks: string[]; probe?: Probe };
type Result = { detail: string; failed?: boolean };

function copyExample(root: string, dir: string) {
  const files = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
  for (const file of files) {
    const source = path.join(root, file);
    if (!fs.lstatSync(source).isFile()) throw new Error("Expected a regular tracked file");
    const target = path.join(dir, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(source, target);
  }
}

export function retestRelease(repo: string, version: string, columns: string[], use: FixUse): Result {
  const probe = use.kind === "upstream" ? use.probe : undefined;
  const cell = use.kind === "ledger" ? use.cell : probe?.cell;
  const checks = use.kind === "ledger" ? use.checks : [];
  if (!cell || (!probe && !checks.length)) return { detail: "Manual check needed. See the steps above." };
  const tmp = fs.mkdtempSync(path.join(tmpdir(), "sentry-retest-"));
  try {
    const rel = path.join("examples", cell);
    const source = path.join(repo, rel);
    const manifest = loadExampleManifest(source, repo);
    if (manifest.ci !== "emulated" || !columns.includes(manifest.column)) {
      return { detail: "Manual check needed. No matching emulated SDK setup." };
    }
    // A home-dependent shim such as Volta can resolve back to itself in the empty home.
    const bin = process.env.npm_execpath ? path.dirname(process.env.npm_execpath) : "";
    if (manifest.column === "js" && (!bin || !process.env.npm_config_user_agent?.startsWith("pnpm/"))) {
      return { failed: true, detail: "Run pnpm --dir tools/checker ledger watch --retest to supply the pnpm executable." };
    }
    const dir = path.join(tmp, rel);
    const remove = use.kind === "ledger" && use.status === "worked-around" ? use.entryId : undefined;
    copyExample(source, dir);
    if (remove) {
      const patch = path.resolve(repo, "tools/checker/ledger/without", cell, `${remove}.patch`);
      if (!fs.existsSync(patch)) return { detail: "Manual check needed. No reviewed patch removes this workaround." };
      execFileSync("git", ["apply", "--no-index", patch], { cwd: dir });
    }
    const file = path.join(tmp, ledgerPath(cell));
    const review = YAML.parse(fs.readFileSync(path.join(repo, ledgerPath(cell)), "utf8"));
    if (use.kind === "ledger") {
      review["expected-failures"] = (review["expected-failures"] ?? []).filter((f: { ledger: string }) => f.ledger !== use.entryId);
      if (remove) review.entries = review.entries.filter((e: { id: string }) => e.id !== remove);
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, YAML.stringify(review));
    if (remove) {
      const lint = lintCell({ id: cell, relPath: rel, absPath: dir, manifest: loadExampleManifest(dir, tmp) }, repo);
      if (!lint.ok) throw new Error(lint.errors.join(" "));
    }
    const candidate: Candidate = { cell, version, checks, probe };
    const child = spawnSync(process.execPath, [import.meta.filename, JSON.stringify(candidate)], {
      cwd: tmp,
      env: {
        PATH: [bin, path.dirname(process.execPath), process.env.PATH].filter(Boolean).join(path.delimiter),
        HOME: tmp,
        CI: "true",
      },
      stdio: "inherit",
    });
    if (child.status === 0) {
      return { detail: `Emulated checks passed (${probe?.check ?? checks.join(", ")}). Verify hosted behavior separately.` };
    }
    return { failed: true, detail: child.status === 2 ? "Emulated checks did not pass." : "Could not complete the retest." };
  } catch (error) {
    return { failed: true, detail: `Could not prepare the isolated example. ${error instanceof Error ? error.message : String(error)}` };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
  }
}

function install(dir: string, manifest: ExampleManifest, version: string) {
  const run = (command: string, ...args: string[]) => execFileSync(command, args, { cwd: dir, stdio: "inherit" });
  switch (manifest.column) {
    case "js":
      run("pnpm", "add", "--save-exact", `${manifest.sdk}@${version}`);
      run("pnpm", "run", "--if-present", "build");
      break;
    case "python":
      run("uv", "add", "--no-sync", `${manifest.sdk}==${version}`);
      run("uv", "sync", "--frozen");
      break;
    case "laravel":
    case "php":
      run("composer", "require", `${manifest.sdk}:${version}`, "--with-dependencies", "--no-interaction", "--no-progress");
      break;
    default:
      throw new Error("Unsupported SDK package manager");
  }
  if (readInstalledSdkVersion(dir, manifest) !== version) throw new Error("Installed SDK differs from the released version");
}

async function checkInvalidPhoto(dir: string): Promise<boolean> {
  const { startSentryLocal } = await import("../receiver/sentry-local.ts");
  await using local = await startSentryLocal("invalid-photo");
  execFileSync("php", [path.join(import.meta.dirname, "../../ledger/invalid-photo.php")], {
    cwd: dir,
    env: {
      ...process.env,
      SENTRY_LARAVEL_DSN: local.dsn,
      MODEL_BASE_URL: "http://127.0.0.1:1",
      OPENROUTER_API_KEY: "emulated",
    },
    stdio: "inherit",
  });
  const capture = await local.finish();
  const decision = capture.spans.filter(isDecideSpan);
  return !capture.failures.length && decision.length === 1 && isErrorStatus(decision[0]);
}

export function checkProbe(run: string, check: "current-instructions" | "function-id", manifest: ExampleManifest): boolean {
  const spans = fs.readFileSync(path.join(run, "capture.ndjson"), "utf8").trim().split("\n")
    .flatMap(line => (JSON.parse(line) as CaptureLine).spans);
  if (check === "function-id") {
    return manifest.agents.length === 1 && [isAgentSpan, isModelCallSpan, isToolSpan].every(matches => {
      const relevant = spans.filter(matches);
      return relevant.length > 0 && relevant.every(s => s.data["gen_ai.function_id"] === manifest.agents[0]);
    });
  }
  const calls = JSON.parse(fs.readFileSync(path.join(run, "calls.json"), "utf8")) as
    Array<{ jsonBody: { messages: Array<{ role: string; content: string }> } }>;
  const models = spans.filter(isModelCallSpan).sort((a, b) => a.start_timestamp - b.start_timestamp);
  return models.length === calls.length && calls.length > 1 && calls.every((call, i) => {
    const system = call.jsonBody.messages.filter(m => m.role === "system");
    const instructions = JSON.parse(String(models[i].data["gen_ai.system_instructions"] ?? "[]"));
    return system.length === 1 && system[0].content.length > 0 && instructions.length === 1 &&
      instructions[0].content === system[0].content;
  });
}

if (import.meta.main) {
  const { checkCell } = await import("../runner.ts");
  const { cell, version, probe, checks } = JSON.parse(process.argv[2]) as Candidate;
  const dir = path.resolve("examples", cell);
  const manifest = loadExampleManifest(dir, process.cwd());
  install(dir, manifest, version);
  const summary = await checkCell(cell, { mode: "emulated", repoRoot: process.cwd() });
  const rows = summary.scenarios.flatMap(s => s.checks).filter(c => c.status !== "skipped");
  const confirmed = checks.every(id => rows.some(c => c.id === id) &&
    rows.every(c => c.id !== id || (c.status === "pass" && !c.expectedFailure)));
  const matched = !probe || (summary.passed && (probe.check === "invalid-photo"
    ? await checkInvalidPhoto(dir)
    : checkProbe(path.join("runs", "examples", cell, probe.scenario), probe.check, manifest)));
  if (summary.passed && !matched) console.error(`Evidence differs for ${probe?.check}`);
  if (!confirmed) console.error(`Missing or failing checks: ${checks.join(", ")}`);
  if (!summary.passed || !confirmed || !matched) process.exitCode = 2;
}
