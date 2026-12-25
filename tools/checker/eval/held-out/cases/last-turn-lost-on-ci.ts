// Issue 41: on a CI runner (CI=true) the Slack bot's server skipped its shutdown, so the last
// turn's spans never left the process: "expected 3 turn(s), got 2". Local runs never showed it.
// Expected: the thread scenario passes with CI=true. Runs the real example in its own clone.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const root = path.resolve(process.argv[2] ?? ".");
const clone = mkdtempSync(path.join(tmpdir(), "last-turn-"));
let exitCode = 0;
try {
  execFileSync("git", ["clone", "-q", "--shared", root, clone]);
  const cell = "channel-bot/js-eve";
  const install = ["install", "--frozen-lockfile", "--prefer-offline"];
  execFileSync("pnpm", ["--dir", path.join(clone, "tools/checker"), ...install], { stdio: "ignore" });
  execFileSync("pnpm", ["--dir", path.join(clone, "examples", cell), ...install], { stdio: "ignore" });
  execFileSync("pnpm", ["--dir", path.join(clone, "examples", cell), "build"], { stdio: "ignore" });
  const run = spawnSync("pnpm", ["--dir", path.join(clone, "tools/checker"), "check", cell, "--scenario", "thread", "--details"], {
    encoding: "utf8", env: { ...process.env, CI: "true" },
  });
  const out = run.stdout + run.stderr;
  const reason = /^Error: .*$/m.exec(out)?.[0] ?? /expected 3 turn\(s\), got \d+/.exec(out)?.[0] ?? out.slice(-300);
  if (run.status !== 0) {
    console.log(`FAIL: the thread scenario loses spans when CI=true. ${reason}`);
    exitCode = 1;
  } else if (!/\| turn-is-one-trace \| required \| pass \|.*3 turn\(s\) match/.test(out)) {
    console.log("FAIL: the check passed without confirming all 3 turns");
    exitCode = 1;
  } else console.log("ok");
} finally {
  rmSync(clone, { recursive: true, force: true });
}
process.exit(exitCode);
