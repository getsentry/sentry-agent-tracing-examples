import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { EmulateHarness } from "../../../../tools/checker/src/emulate/server.ts";
import {
  loadEmulateSeeds,
  loadEmulateYaml,
} from "../../../../tools/checker/src/manifest.ts";

await test("the factory fixes the last page without the Sentry SDK", async (t) => {
  const scratch = mkdtempSync(path.join(tmpdir(), "factory-eval-"));
  t.after(() => {
    rmSync(scratch, { recursive: true, force: true });
  });
  const cwd = path.join(scratch, "factory");
  execFileSync("pnpm", ["fixture", cwd], { stdio: "inherit" });
  execFileSync("pnpm", ["install", "--frozen-lockfile"], {
    cwd,
    stdio: "inherit",
  });
  const installed = execFileSync(
    "pnpm",
    ["list", "@sentry/*", "--depth", "Infinity", "--parseable"],
    { cwd, encoding: "utf-8" }
  );
  assert.equal(installed.trim(), "", "The fixture installed a Sentry package");
  execFileSync("pnpm", ["typecheck"], { cwd, stdio: "inherit" });

  // Host the external services here so the generated app only sees their URLs.
  const services = new EmulateHarness({
    services: ["ai", "github", "sentry"],
    ...loadEmulateSeeds(cwd),
  });
  t.after(() => services.close());
  await services.start();
  const { ticket } = loadEmulateYaml(cwd);
  await services.loadScenarioRules(ticket);
  const scenario = spawn(process.execPath, ["scenarios/run.ts", "ticket"], {
    cwd,
    stdio: "inherit",
    env: {
      ...process.env,
      SENTRY_DSN: undefined,
      SENTRY_API_BASE_URL: services.sentryBaseUrl,
      GITHUB_API_BASE_URL: services.githubBaseUrl,
      MODEL_BASE_URL: services.modelBaseUrl,
      OPENROUTER_API_KEY: "emulate",
    },
  });
  await once(scenario, "close");
  assert.equal(scenario.exitCode, 0);
  assert.ok(
    !services.getRecordedCalls().some((call) => call.strictMiss === true)
  );
});
