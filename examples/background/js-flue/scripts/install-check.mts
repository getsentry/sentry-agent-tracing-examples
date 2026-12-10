// The install check for this cell (docs/system/checker.md, "3a. Install check").
// What it does and needs: the README's "Install check" section.
import { execFileSync, execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleepFor } from "node:timers/promises";

const cellDir = path.resolve(import.meta.dirname, "..");
// Pinned: the script overwrites this repository's default branch.
const repo = "sergical/flue-review-sandbox";
const org = "sentry-developer-experience";
const project = "github-harness-flue";
// Pinned, so the Sentry token only ever goes to the project's Sentry.
const sentryApi = "https://sentry.io";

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
/** The package.json scripts the README tells the user to delete: they need this folder's scripts/ and fixtures/. */
const MAINTAINER_SCRIPTS = ["scenario", "install-check"];
const BUG_FIXTURES = "fixtures/first-push";

const RUN_APPEAR_TIMEOUT_MS = 3 * 60_000;
const RUN_FINISH_TIMEOUT_MS = 20 * 60_000;
const SENTRY_TIMEOUT_MS = 10 * 60_000;
const CLOCK_SLACK_MS = 30_000;

// SIGINT or SIGTERM aborts the current wait, so the cleanup in main() still runs.
const interrupt = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (interrupt.signal.aborted) return;
    console.error(`${signal}: stopping, then cleaning up.`);
    interrupt.abort(new Error(`Interrupted by ${signal}.`));
  });
}
const sleep = (ms: number) => sleepFor(ms, undefined, { signal: interrupt.signal });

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

/** Extracts this folder's committed files at HEAD, so untracked or uncommitted local files never reach the sandbox. */
function exportCommitted(dest: string): string {
  const paths = [...COPIED.map(([from]) => from), BUG_FIXTURES];
  const commit = git(cellDir, ["rev-parse", "--short", "HEAD"]);
  if (git(cellDir, ["status", "--porcelain", "--", ...paths]) !== "") {
    console.warn(`Uncommitted changes in the copied files are not tested: this copies commit ${commit}.`);
  }
  const prefix = git(cellDir, ["rev-parse", "--show-prefix"]);
  // From the top level: in a subfolder git would prefix the paths with it, inside a tree that already starts there.
  const top = git(cellDir, ["rev-parse", "--show-toplevel"]);
  const tar = execFileSync("git", ["archive", "--format=tar", `HEAD:${prefix}`, "--", ...paths], { cwd: top, maxBuffer: 64 * 1024 * 1024 });
  execFileSync("tar", ["-x", "-C", dest], { input: tar });
  return commit;
}

/** Makes the default branch hold exactly the copied files. Returns its tip. */
function syncDefaultBranch(work: string, exported: string, defaultBranch: string): string {
  const hasCommits = git(work, ["ls-remote", "--heads", "origin", defaultBranch]) !== "";
  if (hasCommits) git(work, ["checkout", "-B", defaultBranch, `origin/${defaultBranch}`]);
  else git(work, ["symbolic-ref", "HEAD", `refs/heads/${defaultBranch}`]);
  for (const entry of fs.readdirSync(work)) {
    if (entry !== ".git") fs.rmSync(path.join(work, entry), { recursive: true, force: true });
  }
  for (const [from, to] of COPIED) {
    fs.mkdirSync(path.dirname(path.join(work, to)), { recursive: true });
    fs.cpSync(path.join(exported, from), path.join(work, to), { recursive: true });
  }
  const pkgPath = path.join(work, "package.json");
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { scripts: Record<string, string> };
  for (const name of MAINTAINER_SCRIPTS) delete pkg.scripts[name];
  fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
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
function pushBuggyBranch(work: string, exported: string, branch: string): string {
  git(work, ["checkout", "-b", branch]);
  const dest = path.join(work, "src", "lib");
  fs.mkdirSync(dest, { recursive: true });
  fs.cpSync(path.join(exported, BUG_FIXTURES), dest, { recursive: true });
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
  jobs: Array<{ startedAt: string; completedAt: string }>;
}

/** The run of the copied workflow on this branch's head commit. */
async function waitForRun(branch: string, headSha: string): Promise<Run> {
  const fields = "databaseId,status,conclusion,url,jobs";
  const started = Date.now();
  let run: Run | undefined;
  while (!run) {
    if (Date.now() - started > RUN_APPEAR_TIMEOUT_MS) throw new Error(`No workflow run for ${headSha} after 3 minutes.`);
    await sleep(5_000);
    const runs = JSON.parse(
      gh(["run", "list", "-R", repo, "--workflow", "review.yml", "--branch", branch, "--commit", headSha, "--event", "pull_request", "--json", "databaseId"]),
    ) as Array<{ databaseId: number }>;
    if (runs.length > 1) throw new Error(`${runs.length} runs of review.yml for ${headSha}, expected 1.`);
    if (runs[0]) run = JSON.parse(gh(["run", "view", String(runs[0].databaseId), "-R", repo, "--json", fields])) as Run;
  }
  console.log(`Workflow run: ${run.url}`);
  while (run.status !== "completed") {
    if (Date.now() - started > RUN_FINISH_TIMEOUT_MS) throw new Error(`Workflow run ${run.url} did not finish in 20 minutes.`);
    await sleep(10_000);
    run = JSON.parse(gh(["run", "view", String(run.databaseId), "-R", repo, "--json", fields])) as Run;
  }
  return run;
}

type Row = Record<string, unknown>;

async function sentryQuery(token: string, projectId: string, search: string, fields: string[], window: { start: string; end: string }): Promise<Row[]> {
  const params = new URLSearchParams({ dataset: "spans", project: projectId, per_page: "100", query: search, ...window });
  for (const f of fields) params.append("field", f);
  const res = await fetch(`${sentryApi}/api/0/organizations/${org}/events/?${params}`, {
    headers: { authorization: `Bearer ${token}` },
    signal: interrupt.signal,
  });
  if (!res.ok) throw new Error(`Sentry API returned HTTP ${res.status} for "${search}"`);
  return ((await res.json()) as { data?: Row[] }).data ?? [];
}

interface TraceResult {
  trace: string;
  agentSpans: number;
  modelCalls: Row[];
  cost: number;
  /** The comment URL the trace's post_review tool returned. */
  postedUrl: string;
}

/** The run's trace: the one whose reviewer read the pull request's diff at this head SHA, while the run's job ran. */
async function readBackTrace(headSha: string, run: Run): Promise<TraceResult> {
  const token = sentryToken();
  const res = await fetch(`${sentryApi}/api/0/projects/${org}/${project}/`, { headers: { authorization: `Bearer ${token}` }, signal: interrupt.signal });
  if (!res.ok) throw new Error(`Sentry API returned HTTP ${res.status} for project ${org}/${project}`);
  const projectId = String(((await res.json()) as { id: string }).id);
  const job = run.jobs[0];
  if (!job || run.jobs.length !== 1) throw new Error(`Workflow run ${run.url} has ${run.jobs.length} jobs, expected 1.`);
  const window = {
    start: new Date(Date.parse(job.startedAt) - CLOCK_SLACK_MS).toISOString(),
    end: new Date(Date.parse(job.completedAt) + CLOCK_SLACK_MS).toISOString(),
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
      const posts = await sentryQuery(token, projectId, `trace:${trace} span.op:gen_ai.execute_tool gen_ai.tool.name:post_review`, ["id", "gen_ai.tool.call.result"], window);
      const incomplete = calls.filter(
        (c) => !c["gen_ai.provider.name"] || !c["gen_ai.request.model"] || !c["gen_ai.response.model"] || !(Number(c["gen_ai.usage.input_tokens"]) > 0) || !(Number(c["gen_ai.usage.output_tokens"]) > 0),
      );
      // review.ts's post_review returns "Review posted: <comment URL>".
      const postedUrl = /Review posted: (\S+)/.exec(String(posts[0]?.["gen_ai.tool.call.result"] ?? ""))?.[1];
      if (agents.length > 0 && calls.length > 0 && incomplete.length === 0 && posts.length === 1 && postedUrl) {
        const cost = calls.reduce((sum, c) => sum + (Number(c["gen_ai.cost.total_tokens"]) || 0), 0);
        return { trace, agentSpans: agents.length, modelCalls: calls, cost, postedUrl };
      }
      last = `trace ${trace}: ${agents.length} invoke_agent review-lead span(s), ${calls.length} model call(s), ${incomplete.length} without provider, models or tokens, ${posts.length} post_review span(s), posted URL ${postedUrl ?? "(none)"}`;
    }
    await sleep(15_000);
  }
  throw new Error(`Sentry readback failed after 10 minutes: ${last}`);
}

/** Closes every open pull request from the branch and deletes the branch if it exists, whatever state the run left. */
function cleanUp(branch: string): string[] {
  const errors: string[] = [];
  const done: string[] = [];
  const [owner] = repo.split("/");
  try {
    const open = JSON.parse(gh(["api", `repos/${repo}/pulls?state=open&head=${owner}:${branch}`, "--jq", "[.[] | {number, url: .html_url}]"])) as Array<{ number: number; url: string }>;
    for (const pr of open) {
      try {
        gh(["api", "-X", "PATCH", `repos/${repo}/pulls/${pr.number}`, "-f", "state=closed"]);
        done.push(`closed ${pr.url}`);
      } catch (err) {
        errors.push(`close ${pr.url}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  } catch (err) {
    errors.push(`list pull requests from ${branch}: ${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    const exists = gh(["api", `repos/${repo}/git/matching-refs/heads/${branch}`, "--jq", `[.[] | select(.ref == "refs/heads/${branch}")] | length`]) !== "0";
    if (exists) {
      gh(["api", "-X", "DELETE", `repos/${repo}/git/refs/heads/${branch}`]);
      done.push(`deleted ${branch}`);
    }
  } catch (err) {
    errors.push(`delete ${branch}: ${err instanceof Error ? err.message : String(err)}`);
  }
  console.log(`Cleaned up: ${done.length > 0 ? done.join(", ") : "nothing was left"}.`);
  return errors;
}

async function main(): Promise<void> {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "flue-install-check-"));
  const exported = fs.mkdtempSync(path.join(os.tmpdir(), "flue-install-check-files-"));
  const branch = `install-check-${Date.now()}`;
  let failure: string | undefined;
  try {
    const commit = exportCommitted(exported);
    const defaultBranch = JSON.parse(gh(["api", `repos/${repo}`, "--jq", "{d: .default_branch}"])).d as string;
    git(work, ["clone", "--quiet", `https://github.com/${repo}.git`, "."]);
    const baseSha = syncDefaultBranch(work, exported, defaultBranch);
    console.log(`${defaultBranch} at ${baseSha}, the copied files of commit ${commit}`);

    const headSha = pushBuggyBranch(work, exported, branch);
    let pr: { number: number; url: string };
    try {
      pr = JSON.parse(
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
    console.log(`Pull request: ${pr.url} (head ${headSha})`);

    const run = await waitForRun(branch, headSha);
    if (run.conclusion !== "success") throw new Error(`Workflow run ${run.url} ended with ${run.conclusion}.`);
    console.log(`Workflow run succeeded.`);

    const result = await readBackTrace(headSha, run);
    console.log(`Trace: https://${org}.sentry.io/explore/traces/trace/${result.trace}/`);
    console.log(`  ${result.agentSpans} invoke_agent review-lead span(s), ${result.modelCalls.length} model call(s) with provider, model and tokens:`);
    for (const c of result.modelCalls) {
      console.log(`  - ${c["span.description"]}: ${c["gen_ai.provider.name"]}, ${c["gen_ai.usage.input_tokens"]} in / ${c["gen_ai.usage.output_tokens"]} out`);
    }
    console.log(`  Model cost (Sentry's gen_ai.cost.total_tokens): $${result.cost.toFixed(4)}`);

    const comments = JSON.parse(
      gh(["api", `repos/${repo}/issues/${pr.number}/comments`, "--jq", '[.[] | select(.user.login == "github-actions[bot]") | .html_url]']),
    ) as string[];
    if (comments.length !== 1 || comments[0] !== result.postedUrl) {
      throw new Error(`Expected one github-actions[bot] comment on ${pr.url}, the one the trace's post_review posted (${result.postedUrl}); found ${comments.join(", ") || "none"}.`);
    }
    console.log(`Review comment: ${comments[0]}, the one the trace's post_review posted`);
  } catch (err) {
    failure = interrupt.signal.aborted ? (interrupt.signal.reason as Error).message : err instanceof Error ? err.message : String(err);
  } finally {
    const cleanupErrors = cleanUp(branch);
    if (cleanupErrors.length > 0) failure = [failure, `Cleanup failed:\n${cleanupErrors.join("\n")}`].filter(Boolean).join("\n");
    fs.rmSync(work, { recursive: true, force: true });
    fs.rmSync(exported, { recursive: true, force: true });
  }
  if (failure) {
    console.error(`FAIL: ${failure}`);
    process.exitCode = 1;
  } else {
    console.log("PASS");
  }
}

await main();
