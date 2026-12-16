import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import test from "node:test";

function plan(event: string, inputs: Record<string, string> = {}, args: string[] = []) {
  const file = path.join(import.meta.dirname, "../src/ci-matrix.ts");
  return JSON.parse(execFileSync(process.execPath, [file, ...args], {
    encoding: "utf8",
    env: { GITHUB_EVENT_NAME: event, ...inputs },
  })) as { run_mode: string; matrix: { id: string; max_cost: number }[] };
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
