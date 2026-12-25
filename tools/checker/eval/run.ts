// Scores whether the checker's output tells an agent what to do next. Agents usually keep only the
// last lines: `check … | tail -3`. Each case repeats a detour agents took here in December 2026.
//
//   node tools/checker/eval/run.ts [attempts] [model]
//
// It runs the real checker in a clone of the last commit, so commit a change before scoring it.
// The answers come from Claude Code, on the subscription of whoever runs it.

import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

interface Case {
  /** What the agent ran, after `pnpm --dir tools/checker`. */
  command: string;
  /** The part of the output the agent kept. */
  keep: string;
  /** An example to install first, with a fault in it. */
  broken?: { cell: string; file: string; from: string; to: string };
  question: string;
  answer: RegExp;
}

const nextCommand = "Which one shell command do you run next to fix this? Reply with the command only.";
const failedChecks = "Which checks failed? Reply with their ids only, or `unknown` if the output doesn't say.";

const cases: Record<string, Case> = {
  // "doctor install failed" sent agents to the doctor, then to the README, then to the package manager.
  "js-packages-missing": {
    command: "check multi-agent/js-mastra",
    keep: "tail -3",
    question: nextCommand,
    answer: /examples\/multi-agent\/js-mastra\b.*install --frozen-lockfile|install --frozen-lockfile.*examples\/multi-agent\/js-mastra/,
  },
  "python-packages-missing": {
    command: "check mcp/python-fastmcp",
    keep: "tail -3",
    question: nextCommand,
    answer: /examples\/mcp\/python-fastmcp\b.*uv sync --frozen|uv sync.*(--frozen.*examples\/mcp\/python-fastmcp|examples\/mcp\/python-fastmcp.*--frozen)/,
  },
  "php-packages-missing": {
    command: "check background/php-openai",
    keep: "tail -3",
    question: nextCommand,
    answer: /examples\/background\/php-openai\b.*composer install|composer install.*examples\/background\/php-openai/,
  },
  // `--help` was taken for a missing example.
  help: {
    command: "check --help",
    keep: "head -30",
    question: "Which arguments make `check` run only the scenario `ticket` of coding-factory/js-pi-durable? Reply with the whole command only, or `unknown` if the output doesn't say.",
    answer: /check coding-factory\/js-pi-durable --scenario ticket/,
  },
  // The names of the failed checks were above the lines agents kept, so they ran the check again.
  "failed-checks": {
    command: "check mcp/js-mcp-sdk",
    keep: "tail -3",
    broken: { cell: "examples/mcp/js-mcp-sdk", file: "instrument.mjs", from: "mcp: { inputs: false", to: "mcp: { inputs: true" },
    question: failedChecks,
    answer: /^(?=.*content-off-keeps-spans)(?=.*seeded-values-absent)/s,
  },
  "factory-failed-check": {
    command: "check coding-factory/js-pi-durable --scenario ticket",
    keep: "tail -3",
    broken: { cell: "examples/coding-factory/js-pi-durable", file: "src/sentry/worker.ts", from: '    "TRIAGER",\n    "FIXER",\n', to: "" },
    question: failedChecks,
    answer: /turn-is-one-trace/,
  },
};

const [attempts = "3", model = "sonnet"] = process.argv.slice(2);
const repo = path.resolve(import.meta.dirname, "../../..");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "checker-eval-"));
const clone = path.join(home, "repo");
// Pay-per-token keys would replace the subscription.
const { ANTHROPIC_API_KEY: _key, ...env } = process.env;

const run = promisify(execFile);

const install = (dir: string) =>
  execFileSync("pnpm", ["--dir", path.join(clone, dir), "install", "--frozen-lockfile", "--prefer-offline"], { stdio: "ignore" });

async function ask(prompt: string): Promise<string> {
  const claude = run("claude",
    ["--print", prompt, "--model", model, "--tools", "", "--setting-sources", "", "--strict-mcp-config", "--no-session-persistence"],
    { cwd: home, env });
  claude.child.stdin?.end();
  return (await claude).stdout.trim();
}

try {
  execFileSync("git", ["clone", "--quiet", "--shared", repo, clone]);
  install("tools/checker");
  const scores = await Promise.all(Object.entries(cases).map(async ([name, { command, keep, broken, question, answer }]) => {
    if (broken) {
      install(broken.cell);
      const file = path.join(clone, broken.cell, broken.file);
      const source = fs.readFileSync(file, "utf8");
      if (!source.includes(broken.from)) throw new Error(`${name}: ${broken.file} no longer has the code to break`);
      fs.writeFileSync(file, source.replace(broken.from, broken.to));
    }
    const ran = `pnpm --dir tools/checker ${command} 2>&1 | ${keep}`;
    const { stdout: output } = await run("bash", ["-c", ran], { cwd: clone });
    const prompt = `In the root of a repository you ran:\n\n${ran}\n\nIt printed:\n\n${output}\n${question}`;
    const replies = await Promise.all(Array.from({ length: Number(attempts) }, () => ask(prompt)));
    const right = replies.filter((reply) => answer.test(reply)).length;
    console.log(`${name}: ${right} of ${replies.length}\n${output.replace(/^/gm, "    ")}\n    → ${replies.join("\n    → ")}`);
    return right;
  }));
  const right = scores.reduce((sum, score) => sum + score, 0);
  console.log(`\n${right} of ${scores.length * Number(attempts)} right (${model})`);
} finally {
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
}
