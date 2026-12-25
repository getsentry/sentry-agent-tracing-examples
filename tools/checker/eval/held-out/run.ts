// Scores the checker and the coding factory on failures that happened here and that no fix was tuned on.
//
//   node tools/checker/eval/held-out/run.ts [attempts] [model]
//
// It tests a clone of the last commit, so commit a change before scoring it. A replay case repeats the
// failure without a model and passes or fails. An output case asks Claude Code to read the checker's
// output, on the subscription of whoever runs it. Pass 0 attempts to run only the replays.
// Once you use a case to improve something, it is no longer held out: report its score separately.

import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

interface OutputCase {
  /** What the agent ran, from the root of the repository. */
  command: string;
  /** The part of the output the agent kept. */
  keep: string;
  /** Installs one example in the clone and puts the past fault back. */
  setup?: (root: string) => void;
  question: string;
  accept: (reply: string) => boolean;
}

const [attempts = "5", model = "sonnet"] = process.argv.slice(2);
const repo = path.resolve(import.meta.dirname, "../../../..");
const casesDir = path.join(import.meta.dirname, "cases");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "held-out-"));
// A pay-per-token key would replace the subscription. An active virtual environment would hide a missing package.
const { ANTHROPIC_API_KEY: _key, VIRTUAL_ENV: _venv, ...env } = process.env;
const run = promisify(execFile);

const install = (dir: string) =>
  execFileSync("pnpm", ["--dir", dir, "install", "--frozen-lockfile", "--prefer-offline"], { stdio: "ignore" });

function clone(name: string): string {
  const dir = path.join(home, name);
  execFileSync("git", ["clone", "--quiet", "--shared", repo, dir]);
  install(path.join(dir, "tools/checker"));
  return dir;
}

async function ask(prompt: string): Promise<string> {
  const claude = run("claude",
    ["--print", prompt, "--model", model, "--tools", "", "--setting-sources", "", "--strict-mcp-config", "--no-session-persistence"],
    { cwd: home, env });
  claude.child.stdin?.end();
  return (await claude).stdout.trim().replace(/^`+(?:\w+\n)?|\n?`+$/g, "").trim();
}

const score = { replay: [0, 0], output: [0, 0] };
try {
  const shared = clone("replay");
  install(path.join(shared, "examples/coding-factory/js-pi-durable"));
  for (const file of fs.readdirSync(casesDir).sort()) {
    const name = path.basename(file, ".ts");
    const source = path.join(casesDir, file);
    if (!fs.readFileSync(source, "utf8").includes("export default")) {
      const result = await run("node", [source, shared], { env }).then(
        ({ stdout }) => ({ ok: true, text: stdout }),
        (error: { stdout?: string; stderr?: string }) => ({ ok: false, text: `${error.stdout}${error.stderr}` }),
      );
      score.replay[0] += Number(result.ok);
      score.replay[1]++;
      console.log(`${name}: ${result.ok ? "pass" : "FAIL"}\n    ${result.text.trim().split("\n").at(-1)}`);
      continue;
    }
    if (attempts === "0") continue;
    const { command, keep, setup, question, accept } = ((await import(source)) as { default: OutputCase }).default;
    const root = clone(name);
    setup?.(root);
    const ran = `${command} 2>&1 | ${keep}`;
    const { stdout: output } = await run("bash", ["-c", ran], { cwd: root, env });
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    const prompt = `In the root of a repository you ran:\n\n${ran}\n\nIt printed:\n\n${output}\n${question}`;
    const replies = await Promise.all(Array.from({ length: Number(attempts) }, () => ask(prompt)));
    const right = replies.filter(accept).length;
    score.output[0] += right;
    score.output[1] += replies.length;
    console.log(`${name}: ${right} of ${replies.length}\n${output.replace(/^/gm, "    ")}\n    → ${replies.join("\n    → ")}`);
  }
  console.log(`\nReplayed failures caught: ${score.replay.join(" of ")}`);
  if (attempts !== "0") console.log(`Right answers from the output: ${score.output.join(" of ")} (${model})`);
} finally {
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
}
