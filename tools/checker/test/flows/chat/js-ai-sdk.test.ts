import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { ScenarioEvaluation } from "../../../src/evaluator/types.ts";
import type { RecordedHttpCall } from "../../../src/receiver/types.ts";
import { checkCell } from "../../../src/runner.ts";

test("end-to-end checkCell runs examples/chat/js-ai-sdk and verifies saved results", async (t) => {
  const runsDir = process.env.CHECKER_RUNS_DIR ?? fs.mkdtempSync(path.join(os.tmpdir(), "checker-e2e-runs-"));
  if (!process.env.CHECKER_RUNS_DIR) t.after(() => fs.rmSync(runsDir, { recursive: true, force: true }));

  const summary = await checkCell("examples/chat/js-ai-sdk", { mode: "emulated", runsDir });

  assert.equal(summary.passed, true);
  assert.equal(summary.cell, "chat/js-ai-sdk");
  assert.equal(summary.mode, "emulated");
  assert.equal(summary.blocked, false);
  assert.equal(summary.scenarios.length, 6);

  const cellRunsDir = path.join(runsDir, "examples", "chat", "js-ai-sdk");
  const summaryFile = JSON.parse(fs.readFileSync(path.join(cellRunsDir, "summary.json"), "utf8")) as {
    passed: boolean;
    fullRun?: boolean;
    scenarios: ScenarioEvaluation[];
  };
  assert.equal(summaryFile.passed, true);
  assert.equal(summaryFile.fullRun, true);

  for (const scenarioName of ["two-turns", "tool-failure", "provider-error", "provider-error-zdr", "zdr-tenant", "regular-tenant"]) {
    const resPath = path.join(cellRunsDir, scenarioName, "results.json");
    assert.equal(fs.existsSync(resPath), true, `Missing ${resPath}`);
    assert.equal(fs.existsSync(path.join(cellRunsDir, scenarioName, "extra-calls.json")), false);
    const saved = JSON.parse(fs.readFileSync(resPath, "utf8")) as ScenarioEvaluation;
    assert.equal(saved.passed, true);
    assert.equal(saved.didHappen, true);
    assert.equal(saved.strictModeMisses, 0);
    assert.deepEqual(saved.unexpectedFailures, []);
    assert.deepEqual(saved.inconclusiveChecks, []);

    const calls = JSON.parse(
      fs.readFileSync(path.join(cellRunsDir, scenarioName, "calls.json"), "utf8"),
    ) as RecordedHttpCall[];
    for (const c of calls) {
      if (c.headers.authorization !== undefined) {
        assert.equal(c.headers.authorization, "[REDACTED]");
      }
    }

    const byId = new Map(saved.checks.map((c) => [c.id, c]));
    assert.equal(byId.get("request-no-openrouter-cache")?.status, "pass");
    assert.equal(byId.get("request-openrouter-data-collection-deny")?.status, "pass");
    assert.equal(byId.get("turn-is-one-trace")?.status, "pass");

    assert.equal(byId.get("agents-named")?.hosted, undefined);
    assert.deepEqual(byId.get("agents-named")?.app, ["function-id"]);
    if (scenarioName === "tool-failure") {
      assert.equal(byId.get("errors-in-turn-trace")?.status, "pass");
    }
    if (scenarioName === "provider-error") {
      assert.equal(byId.get("provider-error-is-issue")?.status, "pass");
      assert.deepEqual(byId.get("provider-error-is-issue")?.workarounds, ["streamtext-on-error"]);
      assert.equal(byId.get("errors-in-turn-trace")?.status, "pass");
    }
    if (scenarioName === "zdr-tenant") {
      assert.equal(byId.get("content-off-keeps-spans")?.status, "pass");
      assert.equal(byId.get("seeded-values-absent")?.status, "pass");
    }
    if (scenarioName === "regular-tenant") {
      assert.equal(byId.get("content-on-elsewhere")?.status, "pass");
    }
  }
});
