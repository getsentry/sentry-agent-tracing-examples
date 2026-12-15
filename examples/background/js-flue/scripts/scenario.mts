// Plays one scenario through the reviewer's real entry point, the CLI run a
// GitHub Actions job makes (`pnpm review --message ...`):
//   1. opens a pull request in GITHUB_REPOSITORY from the files in fixtures/,
//      between two temporary branches it creates,
//   2. runs the reviewer on it, as the `pull_request` workflow would,
//   3. checks what landed on the pull request, which GitHub calls the reviewer
//      made, and what reached Sentry,
//   4. closes the pull request and deletes both branches.
// Against the checker's GitHub emulator (GITHUB_API_URL on 127.0.0.1) it uses
// the repository and tokens seeded from emulate.yaml's `github:` block. Live,
// it uses GITHUB_TOKEN and GITHUB_REPOSITORY.
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

const cellDir = path.resolve(import.meta.dirname, "..");
const apiUrl = (process.env.GITHUB_API_URL || "https://api.github.com").replace(/\/+$/, "");
const emulated = ["127.0.0.1", "localhost"].includes(new URL(apiUrl).hostname);

// Against the emulator, always the values seeded in emulate.yaml, so exported
// live credentials can't reach an emulated run.
const repo = emulated ? "jane/storefront" : (process.env.GITHUB_REPOSITORY ?? "");
/** Opens the pull request and pushes to it, as its author would. */
const authorToken = emulated ? "ghp_emulate_jane" : (process.env.GITHUB_TOKEN ?? "");
/** What the workflow hands the reviewer as GITHUB_TOKEN. */
const reviewerToken = emulated ? "ghp_emulate_actions" : (process.env.GITHUB_TOKEN ?? "");

/** A line only the first push has (the off-by-one loop), and one only the fix has. */
const FIRST_PUSH_LINE = "for (let i = 1; i < options.attempts; i++)";
const FIX_LINE = "for (let attempt = 1; attempt <= options.attempts; attempt++)";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function github<T = Record<string, unknown>>(method: string, route: string, body?: unknown): Promise<T> {
  const res = await fetch(`${apiUrl}${route}`, {
    method,
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${authorToken}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!res.ok) throw new Error(`GitHub ${method} ${route} failed: ${res.status} ${await res.text()}`);
  return (res.status === 204 ? {} : await res.json()) as T;
}

async function getFile(file: string, ref: string): Promise<{ sha: string; content: string } | undefined> {
  const res = await fetch(`${apiUrl}/repos/${repo}/contents/${file}?ref=${encodeURIComponent(ref)}`, {
    headers: { accept: "application/vnd.github+json", authorization: `Bearer ${authorToken}` },
  });
  if (res.status === 404) return undefined;
  if (!res.ok) throw new Error(`GitHub GET contents/${file} failed: ${res.status} ${await res.text()}`);
  const got = (await res.json()) as { sha: string; content: string };
  return { sha: got.sha, content: got.content.replaceAll("\n", "") };
}

/** Commits fixtures/<dir>/*.ts to src/lib/ on the branch, skipping files that already match. */
async function commitFixtures(dir: string, branch: string, message: string): Promise<void> {
  for (const name of fs.readdirSync(path.join(cellDir, "fixtures", dir)).sort()) {
    const file = `src/lib/${name}`;
    const content = fs.readFileSync(path.join(cellDir, "fixtures", dir, name)).toString("base64");
    const existing = await getFile(file, branch);
    if (existing?.content === content) continue;
    await github("PUT", `/repos/${repo}/contents/${file}`, {
      message,
      branch,
      content,
      ...(existing ? { sha: existing.sha } : {}),
    });
  }
}

/** What the scenario created in the repository, so cleanup removes exactly that, even after a partial setup. */
interface Created {
  branches: string[];
  pr?: number;
}

async function createBranch(created: Created, name: string, from: string): Promise<void> {
  const tip = await github<{ object: { sha: string } }>("GET", `/repos/${repo}/git/ref/heads/${from}`);
  await github("POST", `/repos/${repo}/git/refs`, { ref: `refs/heads/${name}`, sha: tip.object.sha });
  created.branches.push(name);
}

/**
 * The pull request merges a head branch into a temporary base branch, both
 * cut from the default branch, so nothing is written to the default branch.
 */
async function openPullRequest(created: Created): Promise<{ number: number; branch: string }> {
  const { default_branch: defaultBranch } = await github<{ default_branch: string }>("GET", `/repos/${repo}`);
  const stamp = Date.now();
  const base = `review-scenario-${stamp}-base`;
  const branch = `review-scenario-${stamp}`;
  await createBranch(created, base, defaultBranch);
  await commitFixtures("base", base, "Add the JSON client");
  await createBranch(created, branch, base);
  await commitFixtures("first-push", branch, "Retry failed JSON requests");
  const pull = await github<{ number: number }>("POST", `/repos/${repo}/pulls`, {
    title: "Retry failed JSON requests",
    head: branch,
    base,
    body: "getJson now retries up to three times with a growing backoff.",
  });
  created.pr = pull.number;
  return { number: pull.number, branch };
}

/** Attempts every cleanup step, then throws if any failed. */
async function cleanUp(created: Created): Promise<void> {
  const errors: string[] = [];
  const attempt = async (step: string, work: () => Promise<unknown>) => {
    try {
      await work();
    } catch (err) {
      errors.push(`${step}: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  if (created.pr !== undefined) {
    const pr = created.pr;
    await attempt(`close #${pr}`, () => github("PATCH", `/repos/${repo}/pulls/${pr}`, { state: "closed" }));
  }
  for (const branch of [...created.branches].reverse()) {
    await attempt(`delete ${branch}`, () => github("DELETE", `/repos/${repo}/git/refs/heads/${branch}`));
  }
  if (errors.length > 0) throw new Error(`Cleanup failed:\n${errors.join("\n")}`);
}

async function comments(pr: number): Promise<Array<{ body: string; html_url: string }>> {
  return github("GET", `/repos/${repo}/issues/${pr}/comments`);
}

interface RecordedCall {
  method: string;
  path: string;
  status: number;
  responseText: string;
}

/**
 * A pass-through to the GitHub API that records each call the reviewer makes
 * and GitHub's answer, so the scenario checks what really happened on the
 * wire, not what the app or the SDK reported.
 */
async function recordingGitHub(): Promise<{ url: string; calls: RecordedCall[]; close: () => Promise<void> }> {
  const calls: RecordedCall[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (d: Buffer) => chunks.push(d));
    req.on("end", () => {
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (value !== undefined && !["host", "connection", "content-length"].includes(key)) {
          headers.set(key, Array.isArray(value) ? value.join(", ") : value);
        }
      }
      const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
      fetch(`${apiUrl}${req.url ?? "/"}`, { method: req.method, headers, ...(body ? { body } : {}) })
        .then(async (upstream) => {
          const text = await upstream.text();
          calls.push({ method: req.method ?? "GET", path: (req.url ?? "/").split("?")[0], status: upstream.status, responseText: text });
          res.writeHead(upstream.status, { "content-type": upstream.headers.get("content-type") ?? "application/json" });
          res.end(text);
        })
        .catch((err: unknown) => {
          res.writeHead(502);
          res.end(String(err));
        });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${port}`,
    calls,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

/** One reviewer run, the way github-workflow/review.yml starts it. Resolves with the GitHub calls it made. */
async function review(pr: number, token: string): Promise<RecordedCall[]> {
  const proxy = await recordingGitHub();
  // The workflow passes GITHUB_TOKEN; the tool-failure run passes none.
  const { GITHUB_TOKEN: _token, ...hostEnv } = process.env;
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn("pnpm", ["review", "--message", `Review pull request #${pr} and post your review.`], {
        cwd: cellDir,
        env: {
          ...hostEnv,
          GITHUB_API_URL: proxy.url,
          GITHUB_REPOSITORY: repo,
          PR_NUMBER: String(pr),
          ...(token ? { GITHUB_TOKEN: token } : {}),
        },
        stdio: ["ignore", "inherit", "inherit"],
      });
      child.on("error", reject);
      child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`pnpm review exited with ${code}`))));
    });
    return proxy.calls;
  } finally {
    await proxy.close();
  }
}

/** The file patches of the diff the reviewer read: GitHub's compare answer for the pull request. */
function patchesRead(calls: RecordedCall[]): string[] {
  const compare = calls.find((c) => c.method === "GET" && c.path.startsWith(`/repos/${repo}/compare/`) && c.status === 200);
  if (!compare) throw new Error("The reviewer never read the pull request's diff");
  const files = (JSON.parse(compare.responseText) as { files?: Array<{ patch?: string }> }).files ?? [];
  const patches = files.map((f) => f.patch ?? "").filter(Boolean);
  if (patches.length === 0) throw new Error("The pull request's diff has no patches");
  return patches;
}

interface CapturedSpan {
  trace_id: string;
  span_id: string;
  parent_span_id?: string;
  status?: string;
  data: Record<string, unknown>;
}

const captureFile = process.env.CHECKER_CAPTURE_FILE;
const evidenceFile = process.env.CHECKER_EVIDENCE_FILE;

function recordJob(failed: boolean): void {
  if (!evidenceFile) return;
  const agents = ["review-lead", "correctness-reviewer", "style-reviewer"];
  fs.appendFileSync(evidenceFile, `${JSON.stringify({ kind: "task", agents, tools: [{ name: "post_review", failed }] })}\n`);
}

function capturedSpans(): CapturedSpan[] {
  const text = captureFile && fs.existsSync(captureFile) ? fs.readFileSync(captureFile, "utf8") : "";
  return text
    .split("\n")
    .filter((line) => line.trim())
    .flatMap((line) => (JSON.parse(line) as { spans?: CapturedSpan[] }).spans ?? []);
}

/**
 * Fails unless what the app sent to Sentry (the checker's capture, written as
 * items arrive) passes `check`, which throws to explain what is missing. The
 * reviewer has exited by now, so anything missing was not delivered. Outside
 * the checker there is no capture, so the assertion is skipped.
 */
async function expectCaptured(what: string, check: (spans: CapturedSpan[]) => void): Promise<void> {
  if (!captureFile) {
    console.warn(`skipped (no CHECKER_CAPTURE_FILE): ${what}`);
    return;
  }
  // The checker may still be reading envelopes from Sentry Local when the reviewer exits.
  const deadline = Date.now() + 20_000;
  for (;;) {
    try {
      check(capturedSpans());
      return;
    } catch (err) {
      if (Date.now() >= deadline) throw new Error(`Not in the capture after 20s: ${what}: ${(err as Error).message}`);
      await sleep(200);
    }
  }
}

const operation = (s: CapturedSpan) => s.data["gen_ai.operation.name"];
const toolSpans = (spans: CapturedSpan[], tool: string) =>
  spans.filter((s) => operation(s) === "execute_tool" && s.data["gen_ai.tool.name"] === tool);
const text = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value ?? ""));

/** Every string in a gen_ai messages attribute, joined: the text a model call got. */
function messageText(raw: unknown): string {
  const strings: string[] = [];
  const walk = (v: unknown): void => {
    if (typeof v === "string") strings.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  try {
    walk(typeof raw === "string" ? JSON.parse(raw) : raw);
  } catch {
    strings.push(text(raw));
  }
  return strings.join("\n");
}

/**
 * In the run whose read_pull_request result holds every patch the recorded
 * GitHub read returned: each delegated agent span (an invoke_agent under
 * another one) has a model call whose input (system instructions and
 * messages) holds every one of those patches, and the run posted its review
 * through an execute_tool span for post_review.
 */
function expectRunTrace(spans: CapturedSpan[], patches: string[]): void {
  const read = toolSpans(spans, "read_pull_request").find((s) => {
    const result = text(s.data["gen_ai.tool.call.result"]);
    return patches.every((patch) => result.includes(patch));
  });
  if (!read) throw new Error("no read_pull_request result holds every file patch GitHub returned");
  const trace = spans.filter((s) => s.trace_id === read.trace_id);
  if (toolSpans(trace, "post_review").length === 0) throw new Error("the run has no execute_tool span for post_review");
  const byId = new Map(trace.map((s) => [s.span_id, s]));
  const agentAncestor = (s: CapturedSpan) => {
    for (let p = byId.get(s.parent_span_id ?? ""); p; p = byId.get(p.parent_span_id ?? "")) {
      if (operation(p) === "invoke_agent") return p;
    }
    return undefined;
  };
  const delegated = trace.filter((s) => operation(s) === "invoke_agent" && agentAncestor(s));
  if (delegated.length !== 2) throw new Error(`expected 2 delegated agent spans in the run, found ${delegated.length}`);
  for (const agent of delegated) {
    const got = trace.some((s) => {
      if (operation(s) !== "chat" || agentAncestor(s) !== agent) return false;
      const input = `${messageText(s.data["gen_ai.system_instructions"])}\n${messageText(s.data["gen_ai.input.messages"])}`;
      return patches.every((patch) => input.includes(patch));
    });
    if (!got) throw new Error(`delegated agent span ${agent.span_id} got no model input holding every file patch`);
  }
}

/** A run reviewed the pull request: it read `line` in the diff, passed the whole diff on, and added one comment. */
async function expectReviewPosted(pr: number, calls: RecordedCall[], line: string, before: number): Promise<void> {
  const patches = patchesRead(calls);
  if (!patches.some((p) => p.includes(line))) throw new Error(`The diff the reviewer read does not hold "${line}"`);
  const after = await comments(pr);
  if (after.length !== before + 1) {
    throw new Error(`Expected one new review comment on #${pr}, found ${after.length - before}`);
  }
  console.error(`review posted: ${after.at(-1)?.html_url}`);
  await expectCaptured("the run's subagents got every file patch, and it posted through post_review", (spans) =>
    expectRunTrace(spans, patches),
  );
}

async function runScenario(name: string, created: Created): Promise<void> {
  const pull = await openPullRequest(created);
  console.error(`opened ${repo}#${pull.number}`);
  switch (name) {
    case "run": {
      // The pull request is opened, then its author pushes a fix: one run each.
      const first = await review(pull.number, reviewerToken);
      await expectReviewPosted(pull.number, first, FIRST_PUSH_LINE, 0);
      recordJob(false);
      await commitFixtures("second-push", pull.branch, "Check response.ok and retry every attempt");
      const second = await review(pull.number, reviewerToken);
      if (patchesRead(second).some((p) => p.includes(FIRST_PUSH_LINE))) throw new Error("The second run still read the first push");
      await expectReviewPosted(pull.number, second, FIX_LINE, 1);
      recordJob(false);
      return;
    }
    case "tool-failure": {
      // The reviewer runs with no GitHub token on a public repository: reading
      // the pull request works, and GitHub answers the comment with 401.
      const calls = await review(pull.number, "");
      const commentPath = `/repos/${repo}/issues/${pull.number}/comments`;
      const post = calls.find((c) => c.method === "POST" && c.path === commentPath);
      if (post?.status !== 401) throw new Error(`Expected GitHub to answer POST ${commentPath} with 401, got ${post?.status ?? "no call"}`);
      const posted = await comments(pull.number);
      if (posted.length !== 0) throw new Error(`Expected no review comment on #${pull.number}, found ${posted.length}`);
      await expectCaptured("execute_tool post_review with error status", (spans) => {
        if (!toolSpans(spans, "post_review").some((s) => s.status !== undefined && s.status !== "ok")) {
          throw new Error("no post_review tool span has error status");
        }
      });
      recordJob(post.status === 401);
      return;
    }
    default:
      throw new Error(`Unknown scenario: "${name}"`);
  }
}

async function main(): Promise<void> {
  const name = process.argv[2];
  if (!name) {
    console.error("Usage: node scripts/scenario.mts <scenario>");
    process.exit(1);
  }
  if (!repo || !authorToken) {
    throw new Error("Live runs need GITHUB_REPOSITORY (owner/repo of a public test repository) and GITHUB_TOKEN.");
  }
  const created: Created = { branches: [] };
  let failure: unknown;
  try {
    await runScenario(name, created);
  } catch (err) {
    failure = err;
  }
  try {
    await cleanUp(created);
  } catch (err) {
    if (failure === undefined) throw err;
    console.error(err instanceof Error ? err.message : String(err));
  }
  if (failure !== undefined) throw failure;
}

main().catch((err) => {
  console.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
  process.exit(1);
});
