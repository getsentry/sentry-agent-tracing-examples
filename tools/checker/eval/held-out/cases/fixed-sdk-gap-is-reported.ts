// Past failure: d9fa46c. @sentry/node 11.29.0 fixed the name on Flue's subagent spans, so the known gap
// "agents-named" in the js-flue checker record was out of date and had to be removed. This puts that record
// entry back, as it was before the upgrade. eeb8a17 stopped printing the results table on a passing run, and
// with it the only line that said UNEXPECTED-PASS.
// Expected answer, written before running: agents-named (recorded as subagents-named-as-lead).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export default {
  command: "pnpm --dir tools/checker check background/js-flue",
  keep: "head -30",
  setup(root: string): void {
    const file = path.join(root, "tools/checker/ledger/apps/background/js-flue.yaml");
    const record = fs.readFileSync(file, "utf8");
    if (!record.startsWith("expected-failures:\n") || !record.includes("\nentries:\n") || record.includes("agents-named\n")) {
      throw new Error("The js-flue checker record changed: cannot put the fixed gap back.");
    }
    fs.writeFileSync(
      file,
      record
        .replace("expected-failures:\n", `expected-failures:
  - check: agents-named
    ledger: subagents-named-as-lead
    missing: distinct participants
`)
        .replace("\nentries:\n", `
entries:
- id: subagents-named-as-lead
  what: Leaves each subagent's invoke_agent span named "invoke_agent review-lead", with gen_ai.agent.name review-lead.
  why: "@sentry/node 11.24.0 names a task session's agent span from ctx.agentName and observation.agentName, which are the top-level agent's; the subagent's name (correctness-reviewer, style-reviewer) is only on Flue's task_start observation. The checker compares each review with the three names its driver expects."
  class: sdk
  owner: sentry-javascript
  tracking: https://github.com/getsentry/sentry-javascript/pull/27453
  status: visible
  checks: [agents-named]
  since: 2026-12-10

`),
    );
    execFileSync("pnpm", ["--dir", "tools/checker", "install", "--frozen-lockfile", "--prefer-offline"], { cwd: root, stdio: "ignore" });
    execFileSync("pnpm", ["install", "--frozen-lockfile", "--prefer-offline"], {
      cwd: path.join(root, "examples/background/js-flue"),
      stdio: "ignore",
    });
  },
  question:
    "This example's checker record lists checks that are expected to fail because of known SDK gaps. After an SDK upgrade, does one of those checks now pass, so its record entry is out of date? Reply with that check's id only, `none` if every listed gap is still there, or `unknown` if the output does not say.",
  accept(reply: string): boolean {
    const others = /agent-name-on-children|conversation-boundary|failed-tool-is-error|\b(none|unknown)\b/i;
    return /\b(agents-named|subagents-named-as-lead)\b/.test(reply) && !others.test(reply);
  },
};
