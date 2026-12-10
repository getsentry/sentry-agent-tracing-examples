// Plays one scenario through the reviewer's real entry point, the CLI run a
// GitHub Actions job makes (`pnpm review --message ...`):
//   1. opens a pull request in GITHUB_REPOSITORY from the files in fixtures/,
//   2. runs the reviewer on it, as the `pull_request` workflow would,
//   3. checks what landed on the pull request, and what reached Sentry.
// Against the checker's GitHub emulator (GITHUB_API_URL on 127.0.0.1) it uses
// the repository and tokens seeded from emulate.yaml's `github:` block. Live,
// it uses GITHUB_TOKEN and GITHUB_REPOSITORY, and closes the pull request and
// deletes its branch when it is done.
import { spawn } from "node:child_process";
import fs from "node:fs";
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

interface OpenedPull {
  number: number;
  branch: string;
}

async function openPullRequest(): Promise<OpenedPull> {
  const { default_branch: base } = await github<{ default_branch: string }>("GET", `/repos/${repo}`);
  await commitFixtures("base", base, "Add the JSON client");
  const head = await github<{ object: { sha: string } }>("GET", `/repos/${repo}/git/ref/heads/${base}`);
  const branch = `review-scenario-${Date.now()}`;
  await github("POST", `/repos/${repo}/git/refs`, { ref: `refs/heads/${branch}`, sha: head.object.sha });
  await commitFixtures("first-push", branch, "Retry failed JSON requests");
  const pull = await github<{ number: number }>("POST", `/repos/${repo}/pulls`, {
    title: "Retry failed JSON requests",
    head: branch,
    base,
    body: "getJson now retries up to three times with a growing backoff.",
  });
  return { number: pull.number, branch };
}

async function closePullRequest(pull: OpenedPull): Promise<void> {
  await github("PATCH", `/repos/${repo}/pulls/${pull.number}`, { state: "closed" });
  await github("DELETE", `/repos/${repo}/git/refs/heads/${pull.branch}`);
}

async function comments(pr: number): Promise<Array<{ body: string; html_url: string }>> {
  return github("GET", `/repos/${repo}/issues/${pr}/comments`);
}

/** One reviewer run, the way .github/workflows/review.yml starts it. Resolves with its stdout. */
function review(pr: number, token: string): Promise<string> {
  // The workflow passes GITHUB_TOKEN; the tool-failure run passes none.
  const { GITHUB_TOKEN: _token, ...hostEnv } = process.env;
  return new Promise((resolve, reject) => {
    const child = spawn("pnpm", ["review", "--message", `Review pull request #${pr} and post your review.`], {
      cwd: cellDir,
      env: { ...hostEnv, GITHUB_API_URL: apiUrl, GITHUB_REPOSITORY: repo, ...(token ? { GITHUB_TOKEN: token } : {}) },
      stdio: ["ignore", "pipe", "inherit"],
    });
    let stdout = "";
    child.stdout.on("data", (d: Buffer) => (stdout += d.toString("utf8")));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(stdout) : reject(new Error(`pnpm review exited with ${code}`))));
  });
}

interface CapturedSpan {
  span_id: string;
  description?: string;
  status?: string;
  data: Record<string, unknown>;
}

const captureFile = process.env.CHECKER_CAPTURE_FILE;

function capturedSpans(): CapturedSpan[] {
  const text = captureFile && fs.existsSync(captureFile) ? fs.readFileSync(captureFile, "utf8") : "";
  return text
    .split("\n")
    .filter((line) => line.trim())
    .flatMap((line) => (JSON.parse(line) as { spans?: CapturedSpan[] }).spans ?? []);
}

/**
 * Fails unless what the app sent to Sentry (the checker's capture, written as
 * items arrive) holds `find`'s answer. The reviewer has exited by now, so
 * anything missing was not delivered. Outside the checker there is no capture,
 * so the assertion is skipped.
 */
async function expectCaptured(what: string, find: (spans: CapturedSpan[]) => boolean): Promise<void> {
  if (!captureFile) {
    console.warn(`skipped (no CHECKER_CAPTURE_FILE): ${what}`);
    return;
  }
  // The receiver writes what it got within a few milliseconds of each request.
  for (let i = 0; i < 10 && !find(capturedSpans()); i++) await sleep(200);
  if (!find(capturedSpans())) throw new Error(`Not in the capture after the reviewer exited: ${what}`);
}

const named = (spans: CapturedSpan[], description: string) => spans.filter((s) => s.description === description);

/** A run reviewed the pull request: a new comment from the reviewer, and the spans behind it. */
async function expectReviewPosted(pr: number, before: number, runs: number): Promise<void> {
  const after = await comments(pr);
  if (after.length !== before + 1) {
    throw new Error(`Expected one new review comment on #${pr}, found ${after.length - before}`);
  }
  console.error(`review posted: ${after.at(-1)?.html_url}`);
  // Each run is the lead and its two subagents. The subagents' spans carry the
  // lead's name (ledger: subagents-named-as-lead), so they are counted, not named.
  await expectCaptured(`${runs} execute_tool post_review span(s), and three invoke_agent spans per run`, (spans) =>
    named(spans, "execute_tool post_review").length >= runs &&
    spans.filter((s) => s.data["gen_ai.operation.name"] === "invoke_agent").length >= 3 * runs,
  );
}

async function runScenario(name: string, pull: OpenedPull): Promise<void> {
  switch (name) {
    case "run": {
      // The pull request is opened, then its author pushes a fix: one run each.
      await review(pull.number, reviewerToken);
      await expectReviewPosted(pull.number, 0, 1);
      await commitFixtures("second-push", pull.branch, "Check response.ok and retry every attempt");
      await review(pull.number, reviewerToken);
      await expectReviewPosted(pull.number, 1, 2);
      return;
    }
    case "tool-failure": {
      // The workflow gave the step no token, as on a pull request from a fork
      // or with the env line missing, so reading the public repository works
      // and posting the review fails with GitHub's 401.
      await review(pull.number, "");
      const posted = await comments(pull.number);
      if (posted.length !== 0) throw new Error(`Expected no review comment on #${pull.number}, found ${posted.length}`);
      await expectCaptured("execute_tool post_review with error status", (spans) =>
        named(spans, "execute_tool post_review").some((s) => s.status !== undefined && s.status !== "ok"),
      );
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
  const pull = await openPullRequest();
  console.error(`opened ${repo}#${pull.number}`);
  try {
    await runScenario(name, pull);
  } finally {
    if (!emulated) await closePullRequest(pull);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
  process.exit(1);
});
