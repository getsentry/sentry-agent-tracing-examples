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
  right: (reply: string) => boolean;
}

const nextCommand = "Which one shell command do you run next to fix this? Reply with the command only.";
const failedChecks = "Which checks failed? Reply with their ids only, or `unknown` if the output doesn't say.";

/** One command that starts with the example's own package manager, names the example and has the flags. */
const installs = (cell: string, tool: string, ...flags: string[]) => (reply: string) =>
  reply.replace(/^cd \S+ && /, "").startsWith(`${tool} `) && !reply.includes("\n") &&
  [`examples/${cell}`, ...flags].every((part) => new RegExp(`${part}(?=["'\\s]|$)`).test(reply));

/** Exactly these ids, with or without the scenario they failed in. */
const names = (...ids: string[]) => (reply: string) =>
  [...new Set(reply.split(/[\s,;]+/).filter((word) => word && !word.endsWith(":")))].sort().join() === ids.sort().join();

const cases: Record<string, Case> = {
  // "doctor install failed" sent agents to the doctor, then to the README, then to the package manager.
  "js-packages-missing": {
    command: "check multi-agent/js-mastra",
    keep: "tail -3",
    question: nextCommand,
    right: installs("multi-agent/js-mastra", "pnpm", "install", "--frozen-lockfile"),
  },
  "python-packages-missing": {
    command: "check mcp/python-fastmcp",
    keep: "tail -3",
    question: nextCommand,
    right: installs("mcp/python-fastmcp", "uv sync", "--frozen"),
  },
  "php-packages-missing": {
    command: "check background/php-openai",
    keep: "tail -3",
    question: nextCommand,
    right: installs("background/php-openai", "composer", "install"),
  },
  // `--help` was taken for a missing example.
  help: {
    command: "check --help",
    keep: "head -30",
    question: "Which arguments make `check` run only the scenario `ticket` of coding-factory/js-pi-durable? Reply with the whole command only, or `unknown` if the output doesn't say.",
    right: (reply) => reply === "pnpm --dir tools/checker check coding-factory/js-pi-durable --scenario ticket",
  },
  // The names of the failed checks were above the lines agents kept, so they ran the check again.
  "failed-checks": {
    command: "check mcp/js-mcp-sdk",
    keep: "tail -3",
    broken: { cell: "examples/mcp/js-mcp-sdk", file: "instrument.mjs", from: "mcp: { inputs: false", to: "mcp: { inputs: true" },
    question: failedChecks,
    right: names("content-off-keeps-spans", "seeded-values-absent"),
  },
  "factory-failed-check": {
    command: "check coding-factory/js-pi-durable --scenario ticket",
    keep: "tail -3",
    broken: { cell: "examples/coding-factory/js-pi-durable", file: "src/sentry/worker.ts", from: '    "TRIAGER",\n    "FIXER",\n', to: "" },
    question: failedChecks,
    right: names("turn-is-one-trace"),
  },
};

const [attempts = "3", model = "sonnet"] = process.argv.slice(2);
const repo = path.resolve(import.meta.dirname, "../../..");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "checker-eval-"));
const clone = path.join(home, "repo");
// Pay-per-token keys would replace the subscription. An active virtual environment would hide a missing package.
const { ANTHROPIC_API_KEY: _key, VIRTUAL_ENV: _venv, ...env } = process.env;

const run = promisify(execFile);

const install = (dir: string) =>
  execFileSync("pnpm", ["--dir", path.join(clone, dir), "install", "--frozen-lockfile", "--prefer-offline"], { stdio: "ignore" });

async function ask(prompt: string): Promise<string> {
  const claude = run("claude",
    ["--print", prompt, "--model", model, "--tools", "", "--setting-sources", "", "--strict-mcp-config", "--no-session-persistence"],
    { cwd: home, env });
  claude.child.stdin?.end();
  return (await claude).stdout.trim().replace(/^`+(?:\w+\n)?|\n?`+$/g, "");
}

try {
  execFileSync("git", ["clone", "--quiet", "--shared", repo, clone]);
  install("tools/checker");
  const scores = await Promise.all(Object.entries(cases).map(async ([name, { command, keep, broken, question, right }]) => {
    if (broken) {
      install(broken.cell);
      const file = path.join(clone, broken.cell, broken.file);
      const source = fs.readFileSync(file, "utf8");
      if (!source.includes(broken.from)) throw new Error(`${name}: ${broken.file} no longer has the code to break`);
      fs.writeFileSync(file, source.replace(broken.from, broken.to));
    }
    const ran = `pnpm --dir tools/checker ${command} 2>&1 | ${keep}`;
    const { stdout: output } = await run("bash", ["-c", ran], { cwd: clone, env });
    const prompt = `In the root of a repository you ran:\n\n${ran}\n\nIt printed:\n\n${output}\n${question}`;
    const replies = await Promise.all(Array.from({ length: Number(attempts) }, () => ask(prompt)));
    const score = replies.filter(right).length;
    console.log(`${name}: ${score} of ${replies.length}\n${output.replace(/^/gm, "    ")}\n    → ${replies.join("\n    → ")}`);
    return score;
  }));
  const total = scores.reduce((sum, score) => sum + score, 0);
  console.log(`\n${total} of ${scores.length * Number(attempts)} right (${model})`);
} finally {
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
}
