import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

function plan(event: string, inputs: Record<string, string> = {}, args: string[] = []) {
  const file = path.join(import.meta.dirname, "../src/ci-matrix.ts");
  return JSON.parse(execFileSync(process.execPath, [file, ...args], {
    encoding: "utf8",
    env: { GITHUB_EVENT_NAME: event, ...inputs },
  })) as { run_mode: string; run_checker_tests: boolean; matrix: { id: string; is_new: boolean; max_cost: number }[] };
}

test("scheduled checks keep Board opt-in and only the pinned versions run live", () => {
  const board = "multi-agent/js-board";
  const weekly = plan("schedule");
  const latest = plan("schedule", {}, ["latest"]);
  assert.equal(weekly.run_mode, "live");
  assert.equal(latest.run_mode, "emulated");
  assert.deepEqual(weekly.matrix.map(c => c.id), latest.matrix.map(c => c.id));
  assert.equal(weekly.matrix.some(c => c.id === board), false);
  assert.equal(weekly.matrix.find(c => c.id === "channel-bot/js-eve")?.max_cost, 1);

  const manual = plan("workflow_dispatch", { INPUT_MODE: "live", INPUT_CELL: board });
  assert.deepEqual(manual.matrix.map(c => c.id), [board]);
});

test("a PR builds affected examples and only new examples are advisory", () => {
  using repo = mkdtempDisposableSync(path.join(tmpdir(), "matrix-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo.path, env: { PATH: process.env.PATH } });
  git("init", "-q");
  const env = { GIT_DIR: path.join(repo.path, ".git"), GIT_WORK_TREE: repo.path, GITHUB_BASE_REF: "main" };
  function commit(file: string) {
    const target = path.join(repo.path, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, "");
    git("add", file);
    git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", file);
  }
  const existing = "chat/js-ai-sdk";
  const added = "mcp/js-mcp-sdk";
  commit(`examples/${existing}/example.yaml`);
  git("branch", "origin/main");
  const selected = () => plan("pull_request", env).matrix.map(c => [c.id, c.is_new]);
  commit(`tools/checker/ledger/apps/${existing}.yaml`);
  assert.deepEqual(selected(), [[existing, false]]);
  assert.equal(plan("pull_request", env).run_checker_tests, true);
  git("branch", "-f", "origin/main");
  commit(`examples/${existing}/README.md`);
  assert.deepEqual(selected(), [[existing, false]]);
  commit(`examples/${added}/example.yaml`);
  assert.deepEqual(selected(), [[existing, false], [added, true]]);
  assert.equal(plan("workflow_dispatch", { ...env, INPUT_CELL: added }).matrix[0].is_new, true);
  commit(".github/actions/setup-checker/action.yml");
  assert.deepEqual(selected().map(([id]) => id), plan("workflow_dispatch", env).matrix.map(c => c.id));
});
