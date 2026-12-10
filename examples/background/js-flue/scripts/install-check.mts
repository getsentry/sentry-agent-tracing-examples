// The install check (docs/system/checker.md, "3a. Install check"): proves that
// what the README tells a user to copy, the app plus github-workflow/review.yml,
// works on the real GitHub Actions, the real model and the real Sentry project.
//   1. makes the sandbox repository's default branch exactly the copied files
//      (commits and pushes only when they changed),
//   2. pushes a branch with a real bug and opens a pull request,
//   3. waits for the workflow run on that pull request's head commit and
//      requires it to succeed and a comment by github-actions[bot],
//   4. reads the run's trace back from Sentry: found by the head SHA in the
//      reviewer's GitHub compare request, it must hold invoke_agent review-lead
//      and model calls with provider, model and tokens,
//   5. closes the pull request and deletes the branch, also on failure.
// Needs `gh` logged in with push access to the sandbox, which has the Actions
// secrets OPENROUTER_API_KEY and SENTRY_DSN, and `sentry` logged in (or
// SENTRY_AUTH_TOKEN) to read the project back.
import { execFileSync, execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const cellDir = path.resolve(import.meta.dirname, "..");
const repo = process.env.INSTALL_CHECK_REPO || "sergical/flue-review-sandbox";
const org = process.env.SENTRY_ORG || "sentry-developer-experience";
const project = process.env.SENTRY_PROJECT || "github-harness-flue";
const sentryApi = (process.env.SENTRY_BASE_URL || "https://sentry.io").replace(/\/+$/, "");

/** What the README's "Run it for real" tells a user to copy: [path in this folder, path in their repository]. */
const COPIED: Array<[string, string]> = [
  ["src", "src"],
  ["package.json", "package.json"],
  ["pnpm-lock.yaml", "pnpm-lock.yaml"],
  ["pnpm-workspace.yaml", "pnpm-workspace.yaml"],
  ["tsconfig.json", "tsconfig.json"],
  [".gitignore", ".gitignore"],
  ["github-workflow/review.yml", ".github/workflows/review.yml"],
];

const RUN_APPEAR_TIMEOUT_MS = 3 * 60_000;
const RUN_FINISH_TIMEOUT_MS = 20 * 60_000;
const SENTRY_TIMEOUT_MS = 5 * 60_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function gh(args: string[]): string {
  return execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function git(cwd: string, args: string[]): string {
  // gh's credential helper, so pushes use the account `gh` is logged in as.
  const auth = ["-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential"];
  return execFileSync("git", [...auth, ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function sentryToken(): string {
  if (process.env.SENTRY_AUTH_TOKEN) return process.env.SENTRY_AUTH_TOKEN;
  const token = execSync("sentry auth token | tail -1", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  if (!token) throw new Error("No Sentry token: set SENTRY_AUTH_TOKEN or log in with `sentry auth login`.");
  return token;
}

/** Makes the default branch hold exactly the copied files. Returns its tip. */
function syncDefaultBranch(work: string, defaultBranch: string): string {
  const hasCommits = git(work, ["ls-remote", "--heads", "origin", defaultBranch]) !== "";
  if (hasCommits) git(work, ["checkout", "-B", defaultBranch, `origin/${defaultBranch}`]);
  else git(work, ["symbolic-ref", "HEAD", `refs/heads/${defaultBranch}`]);
  for (const entry of fs.readdirSync(work)) {
    if (entry !== ".git") fs.rmSync(path.join(work, entry), { recursive: true, force: true });
  }
  for (const [from, to] of COPIED) {
    fs.mkdirSync(path.dirname(path.join(work, to)), { recursive: true });
    fs.cpSync(path.join(cellDir, from), path.join(work, to), { recursive: true });
  }
  git(work, ["add", "-A"]);
  if (git(work, ["status", "--porcelain"]) === "") {
    console.log(`${defaultBranch} already holds the copied files.`);
  } else {
    git(work, ["commit", "-m", "Copy the Flue PR reviewer from sentry-agent-tracing-examples"]);
    git(work, ["push", "origin", `HEAD:refs/heads/${defaultBranch}`]);
    console.log(`Pushed the copied files to ${defaultBranch}.`);
  }
  return git(work, ["rev-parse", "HEAD"]);
}

/** A branch that adds a retry helper with an off-by-one loop and a dropped `response.ok` check. */
function pushBuggyBranch(work: string, branch: string): string {
  git(work, ["checkout", "-b", branch]);
  const dest = path.join(work, "src", "lib");
  fs.mkdirSync(dest, { recursive: true });
  for (const name of fs.readdirSync(path.join(cellDir, "fixtures", "first-push"))) {
    fs.copyFileSync(path.join(cellDir, "fixtures", "first-push", name), path.join(dest, name));
  }
  git(work, ["add", "-A"]);
  git(work, ["commit", "-m", "Retry failed JSON requests"]);
  git(work, ["push", "origin", `HEAD:refs/heads/${branch}`]);
  return git(work, ["rev-parse", "HEAD"]);
}

interface Run {
  databaseId: number;
  status: string;
  conclusion: string;
  url: string;
  createdAt: string;
  updatedAt: string;
}

async function waitForRun(headSha: string): Promise<Run> {
  const started = Date.now();
  let run: Run | undefined;
  while (!run) {
    if (Date.now() - started > RUN_APPEAR_TIMEOUT_MS) throw new Error(`No workflow run for ${headSha} after 3 minutes.`);
    await sleep(5_000);
    const runs = JSON.parse(
      gh(["run", "list", "-R", repo, "--commit", headSha, "--event", "pull_request", "--json", "databaseId,status,conclusion,url,createdAt,updatedAt"]),
    ) as Run[];
    run = runs[0];
  }
  console.log(`Workflow run: ${run.url}`);
  while (run.status !== "completed") {
    if (Date.now() - started > RUN_FINISH_TIMEOUT_MS) throw new Error(`Workflow run ${run.url} did not finish in 20 minutes.`);
    await sleep(10_000);
    run = JSON.parse(gh(["run", "view", String(run.databaseId), "-R", repo, "--json", "databaseId,status,conclusion,url,createdAt,updatedAt"])) as Run;
  }
  return run;
}

type Row = Record<string, unknown>;

async function sentryQuery(token: string, projectId: string, search: string, fields: string[], window: { start: string; end: string }): Promise<Row[]> {
  const params = new URLSearchParams({ dataset: "spans", project: projectId, per_page: "100", query: search, ...window });
  for (const f of fields) params.append("field", f);
  const res = await fetch(`${sentryApi}/api/0/organizations/${org}/events/?${params}`, { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`Sentry API returned HTTP ${res.status} for "${search}"`);
  return ((await res.json()) as { data?: Row[] }).data ?? [];
}

interface TraceResult {
  trace: string;
  agentSpans: number;
  modelCalls: Row[];
  cost: number;
}

/** The run's trace: the one whose reviewer read the pull request's diff at this head SHA. */
async function readBackTrace(headSha: string, run: Run): Promise<TraceResult> {
  const token = sentryToken();
  const res = await fetch(`${sentryApi}/api/0/projects/${org}/${project}/`, { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`Sentry API returned HTTP ${res.status} for project ${org}/${project}`);
  const projectId = String(((await res.json()) as { id: string }).id);
  const window = {
    start: new Date(Date.parse(run.createdAt) - 60_000).toISOString(),
    end: new Date(Date.parse(run.updatedAt) + 5 * 60_000).toISOString(),
  };
  const modelFields = ["id", "span.description", "gen_ai.provider.name", "gen_ai.request.model", "gen_ai.response.model", "gen_ai.usage.input_tokens", "gen_ai.usage.output_tokens", "gen_ai.cost.total_tokens"];
  const started = Date.now();
  let last = "no span with the head SHA yet";
  while (Date.now() - started < SENTRY_TIMEOUT_MS) {
    const compare = await sentryQuery(token, projectId, `span.op:http.client span.description:"*/repos/${repo}/compare/*...${headSha}"`, ["id", "trace"], window);
    const traces = [...new Set(compare.map((r) => String(r.trace)))];
    if (traces.length > 1) throw new Error(`The head SHA is in ${traces.length} traces: ${traces.join(", ")}`);
    if (traces.length === 1) {
      const trace = traces[0]!;
      const agents = await sentryQuery(token, projectId, `trace:${trace} span.op:gen_ai.invoke_agent span.description:"invoke_agent review-lead"`, ["id"], window);
      const calls = await sentryQuery(token, projectId, `trace:${trace} span.op:gen_ai.chat`, modelFields, window);
      const incomplete = calls.filter(
        (c) => !c["gen_ai.provider.name"] || !c["gen_ai.request.model"] || !c["gen_ai.response.model"] || !(Number(c["gen_ai.usage.input_tokens"]) > 0) || !(Number(c["gen_ai.usage.output_tokens"]) > 0),
      );
      if (agents.length > 0 && calls.length > 0 && incomplete.length === 0) {
        const cost = calls.reduce((sum, c) => sum + (Number(c["gen_ai.cost.total_tokens"]) || 0), 0);
        return { trace, agentSpans: agents.length, modelCalls: calls, cost };
      }
      last = `trace ${trace}: ${agents.length} invoke_agent review-lead span(s), ${calls.length} model call(s), ${incomplete.length} without provider, models or tokens`;
    }
    await sleep(15_000);
  }
  throw new Error(`Sentry readback failed after 5 minutes: ${last}`);
}

async function main(): Promise<void> {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "flue-install-check-"));
  const branch = `install-check-${Date.now()}`;
  let pr: { number: number; url: string } | undefined;
  let branchPushed = false;
  let failed = false;
  try {
    const defaultBranch = JSON.parse(gh(["api", `repos/${repo}`, "--jq", "{d: .default_branch}"])).d as string;
    git(work, ["clone", "--quiet", `https://github.com/${repo}.git`, "."]);
    const baseSha = syncDefaultBranch(work, defaultBranch);
    console.log(`${defaultBranch} at ${baseSha}`);

    const headSha = pushBuggyBranch(work, branch);
    branchPushed = true;
    let created: { number: number; url: string };
    try {
      created = JSON.parse(
        gh([
          "api", "-X", "POST", `repos/${repo}/pulls`, "--jq", "{number, url: .html_url}",
          "-f", `base=${defaultBranch}`, "-f", `head=${branch}`,
          "-f", "title=Retry failed JSON requests",
          "-f", "body=getJson now retries up to three times with a growing backoff.",
        ]),
      );
    } catch (err) {
      // gh reports GitHub's empty-bodied HTTP 500 as "unexpected end of JSON input".
      throw new Error(`GitHub did not open the pull request (POST /repos/${repo}/pulls): ${err instanceof Error ? err.message : String(err)}`);
    }
    pr = created;
    const url = created.url;
    console.log(`Pull request: ${url} (head ${headSha})`);

    const run = await waitForRun(headSha);
    if (run.conclusion !== "success") throw new Error(`Workflow run ${run.url} ended with ${run.conclusion}.`);
    console.log(`Workflow run succeeded.`);

    const comments = JSON.parse(
      gh(["api", `repos/${repo}/issues/${pr.number}/comments`, "--jq", '[.[] | select(.user.login == "github-actions[bot]") | .html_url]']),
    ) as string[];
    if (comments.length !== 1) throw new Error(`Expected 1 comment by github-actions[bot] on ${url}, found ${comments.length}.`);
    console.log(`Review comment: ${comments[0]}`);

    const result = await readBackTrace(headSha, run);
    console.log(`Trace: https://${org}.sentry.io/explore/traces/trace/${result.trace}/`);
    console.log(`  ${result.agentSpans} invoke_agent review-lead span(s), ${result.modelCalls.length} model call(s) with provider, model and tokens:`);
    for (const c of result.modelCalls) {
      console.log(`  - ${c["span.description"]}: ${c["gen_ai.provider.name"]}, ${c["gen_ai.usage.input_tokens"]} in / ${c["gen_ai.usage.output_tokens"]} out`);
    }
    console.log(`  Model cost (Sentry's gen_ai.cost.total_tokens): $${result.cost.toFixed(4)}`);
    console.log("PASS");
  } catch (err) {
    failed = true;
    console.error(`FAIL: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    const cleanupErrors: string[] = [];
    if (pr) {
      try {
        gh(["api", "-X", "PATCH", `repos/${repo}/pulls/${pr.number}`, "-f", "state=closed"]);
      } catch (err) {
        cleanupErrors.push(`close ${pr.url}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (branchPushed) {
      try {
        gh(["api", "-X", "DELETE", `repos/${repo}/git/refs/heads/${branch}`]);
      } catch (err) {
        cleanupErrors.push(`delete ${branch}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    fs.rmSync(work, { recursive: true, force: true });
    if (cleanupErrors.length > 0) {
      failed = true;
      console.error(`Cleanup failed:\n${cleanupErrors.join("\n")}`);
    } else {
      console.log(`Cleaned up:${pr ? ` closed ${pr.url},` : ""}${branchPushed ? ` deleted ${branch}` : " nothing pushed"}.`);
    }
  }
  if (failed) process.exitCode = 1;
}

await main();
