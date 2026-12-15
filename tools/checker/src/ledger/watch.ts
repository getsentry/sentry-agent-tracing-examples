import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { discoverCells, repoRootDir } from "../manifest.ts";
import { retestRelease, type Probe } from "./retest.ts";
import { loadSentryManualYaml } from "./lint.ts";

export interface GitHubRef {
  owner: string;
  repo: string;
  kind: "issues" | "pulls";
  number: string;
}

export type GitHubGet = (apiPath: string) => Promise<unknown>;

export type FixState =
  | "open"
  | "closed-unmerged"
  | "closed-not-planned"
  | "closed-no-fix-commit"
  | "merged-awaiting-release"
  | "released-needs-verification"
  | "lookup-failed";

export type FixUse =
  | {
      kind: "ledger";
      cell: string;
      column: string;
      sdk: string;
      entryId: string;
      what: string;
      status: "visible" | "worked-around";
      checks: string[];
    }
  | { kind: "upstream"; what: string; issue?: string; retest: string; probe?: Probe; replaces?: string };

export interface TrackedFix {
  url: string;
  ref: GitHubRef;
  uses: FixUse[];
  state?: FixState;
  title?: string;
  draft?: boolean;
  fixCommit?: string;
  latestStable?: string;
  error?: string;
  nextStep?: string;
  retest?: string[];
}

export interface UpstreamReport {
  fixes: TrackedFix[];
  untracked: Array<{ where: string; tracking: string }>;
  failures: string[];
}

const UPSTREAM_YAML = path.join("tools", "checker", "ledger", "upstream.yaml");
const STABLE_TAG = /^v?(\d+(?:\.\d+)*)$/;
const REPO_COLUMNS: Record<string, string[]> = {
  "sentry-javascript": ["js"],
  "sentry-python": ["python"],
  "sentry-laravel": ["laravel"],
  "sentry-php": ["php", "laravel"],
};

function parseGitHubTrackingUrl(url: string): GitHubRef | undefined {
  const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/(issues|pull)\/(\d+)\/?(?:[#?].*)?$/.exec(url);
  if (!match) return undefined;
  return {
    owner: match[1],
    repo: match[2],
    kind: match[3] === "pull" ? "pulls" : "issues",
    number: match[4],
  };
}

function canonicalUrl(ref: GitHubRef): string {
  return `https://github.com/${ref.owner}/${ref.repo}/${ref.kind === "pulls" ? "pull" : "issues"}/${ref.number}`;
}

export function collectTrackedFixes(repoRoot: string): Omit<UpstreamReport, "failures"> {
  const byUrl = new Map<string, TrackedFix>();
  const untracked: UpstreamReport["untracked"] = [];
  const add = (tracking: string, where: string, use: FixUse) => {
    const ref = parseGitHubTrackingUrl(tracking);
    if (!ref) {
      untracked.push({ where, tracking });
      return;
    }
    const url = canonicalUrl(ref);
    const fix = byUrl.get(url) ?? { url, ref, uses: [] };
    fix.uses.push(use);
    byUrl.set(url, fix);
  };

  const cells = discoverCells(repoRoot);
  for (const cell of cells) {
    if (!fs.existsSync(path.join(cell.absPath, "sentry-manual.yaml"))) continue;
    for (const entry of loadSentryManualYaml(cell.absPath)) {
      if (entry.status !== "visible" && entry.status !== "worked-around") continue;
      if (!entry.tracking || entry.tracking.startsWith("draft:")) continue;
      add(entry.tracking, `${cell.id}/${entry.id}`, {
        kind: "ledger",
        cell: cell.id,
        column: cell.manifest.column,
        sdk: cell.manifest.sdk,
        entryId: entry.id,
        what: entry.what,
        status: entry.status,
        checks: cell.manifest.expectedFailures.filter((f) => f.ledger === entry.id).map((f) => f.check).concat(
          entry.status === "worked-around" ? entry.checks : [],
        ),
      });
    }
  }

  const upstreamPath = path.join(repoRoot, UPSTREAM_YAML);
  if (fs.existsSync(upstreamPath)) {
    const raw = YAML.parse(fs.readFileSync(upstreamPath, "utf8")) ?? [];
    if (!Array.isArray(raw)) throw new Error(`${UPSTREAM_YAML}: expected a list`);
    for (const item of raw as Array<Record<string, unknown>>) {
      const { tracking, what, issue, retest, replaces } = item;
      if (typeof tracking !== "string" || !parseGitHubTrackingUrl(tracking)) {
        throw new Error(`${UPSTREAM_YAML}: "${String(tracking)}" is not a GitHub issue or pull request URL`);
      }
      if (typeof what !== "string" || typeof retest !== "string") {
        throw new Error(`${UPSTREAM_YAML}: ${tracking} needs "what" and "retest"`);
      }
      const probe = item.probe as Probe | undefined;
      if (probe) {
        const example = cells.find(c => c.id === probe.cell)?.manifest;
        if (example?.ci !== "emulated" || (probe.check !== "invalid-photo" &&
            (!["current-instructions", "function-id"].includes(probe.check) || !example.scenarios[probe.scenario]))) {
          throw new Error(`${UPSTREAM_YAML}: invalid emulated probe for ${tracking}`);
        }
      }
      add(tracking, UPSTREAM_YAML, {
        probe,
        ...(typeof replaces === "string" ? { replaces } : {}),
        kind: "upstream",
        what,
        retest,
        ...(typeof issue === "string" ? { issue } : {}),
      });
    }
  }

  return { fixes: [...byUrl.values()], untracked };
}

function defaultGitHubGet(): GitHubGet {
  const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
  return async (apiPath) => {
    const res = await fetch(`https://api.github.com/${apiPath}`, {
      headers: {
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "sentry-agent-tracing-examples-upstream-watch",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) {
      const limited = res.headers.get("x-ratelimit-remaining") === "0" ? " (rate limit reached; set GITHUB_TOKEN)" : "";
      throw new Error(`GitHub API ${res.status} for ${apiPath}${limited}`);
    }
    return res.json();
  };
}

function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

async function latestStableRelease(get: GitHubGet, ref: GitHubRef): Promise<{ tag: string; version: string } | undefined> {
  const releases = (await get(`repos/${ref.owner}/${ref.repo}/releases?per_page=50`)) as Array<{
    tag_name: string;
    draft: boolean;
    prerelease: boolean;
  }>;
  let best: { tag: string; version: string } | undefined;
  for (const r of releases) {
    const match = STABLE_TAG.exec(r.tag_name);
    if (r.draft || r.prerelease || !match) continue;
    if (!best || compareVersions(match[1], best.version) > 0) best = { tag: r.tag_name, version: match[1] };
  }
  return best;
}

function upgradeCommand(use: Extract<FixUse, { kind: "ledger" }>, ref: GitHubRef, version: string): string {
  const dir = `examples/${use.cell}`;
  if (!REPO_COLUMNS[ref.repo]?.includes(use.column)) {
    return `upgrade the package that ships ${ref.owner}/${ref.repo} ${version} in \`${dir}\``;
  }
  if (use.column === "js") return `\`pnpm --dir ${dir} add ${use.sdk}@${version}\``;
  if (use.column === "python") return `\`uv --directory ${dir} add '${use.sdk}==${version}'\``;
  return `\`composer --working-dir=${dir} require '${use.sdk}:${version}'\``;
}

function retestSteps(fix: TrackedFix, tag: string, version: string): string[] {
  return fix.uses.map((use) => {
    if (use.kind === "upstream") return use.retest.replaceAll("{version}", version).replaceAll("{tag}", tag);
    const dir = `examples/${use.cell}`;
    if (use.status === "visible" && !use.checks.length) {
      return `${use.cell} (${use.entryId}): in a temporary checkout, run ${upgradeCommand(use, fix.ref, version)} and ` +
        `\`pnpm --dir tools/checker check ${dir}\`. Inspect the capture by hand. No contract check detects this behavior: ${use.what}`;
    }
    const removal =
      use.status === "worked-around"
        ? `remove only the workaround marked \`sentry-manual: ${use.entryId}\` and its entry in \`${dir}/sentry-manual.yaml\``
        : `remove the \`expected-failures\` items with \`ledger: ${use.entryId}\` from \`${dir}/example.yaml\``;
    const checks = use.checks.length > 0 ? `; ${[...new Set(use.checks)].join(", ")} must pass` : "";
    return (
      `${use.cell} (${use.entryId}): in a temporary checkout, run ` +
      `${upgradeCommand(use, fix.ref, version)}, ${removal}, then run \`pnpm --dir tools/checker check ${dir}\`${checks}.`
    );
  });
}

async function resolveRelease(get: GitHubGet, fix: TrackedFix, commit: string): Promise<void> {
  fix.fixCommit = commit;
  const latest = await latestStableRelease(get, fix.ref);
  if (!latest) {
    fix.state = "merged-awaiting-release";
    fix.nextStep = "No stable release found yet. Wait for one.";
    return;
  }
  fix.latestStable = latest.tag;
  const cmp = (await get(
    `repos/${fix.ref.owner}/${fix.ref.repo}/compare/${commit}...${encodeURIComponent(latest.tag)}?per_page=1`,
  )) as { status: string };
  if (cmp.status === "ahead" || cmp.status === "identical") {
    fix.state = "released-needs-verification";
    fix.nextStep = `${latest.tag} contains the fix commit. Confirm the behavior before changing the ledger.`;
    fix.retest = retestSteps(fix, latest.tag, latest.version);
  } else {
    fix.state = "merged-awaiting-release";
    fix.nextStep = `Latest stable ${latest.tag} does not contain the fix commit. Wait for the next release.`;
  }
}

async function resolveFix(get: GitHubGet, fix: TrackedFix): Promise<void> {
  const { owner, repo, number } = fix.ref;
  if (fix.ref.kind === "pulls") {
    const pr = (await get(`repos/${owner}/${repo}/pulls/${number}`)) as {
      title: string;
      state: string;
      merged: boolean;
      draft: boolean;
      merge_commit_sha: string | null;
    };
    fix.title = pr.title;
    if (pr.state === "open") {
      fix.state = "open";
      fix.draft = pr.draft;
      fix.nextStep = `[Review and checks](${fix.url}/checks)`;
    } else if (!pr.merged || !pr.merge_commit_sha) {
      fix.state = "closed-unmerged";
      fix.nextStep = "Closed without merging. Find a replacement fix or update the ledger entry by hand.";
    } else {
      await resolveRelease(get, fix, pr.merge_commit_sha);
    }
    return;
  }

  const issue = (await get(`repos/${owner}/${repo}/issues/${number}`)) as {
    title: string;
    state: string;
    state_reason: string | null;
  };
  fix.title = issue.title;
  if (issue.state === "open") {
    fix.state = "open";
    fix.nextStep = "Issue open. Link the fixing pull request in tools/checker/ledger/upstream.yaml once there is one.";
    return;
  }
  if (issue.state_reason === "not_planned") {
    fix.state = "closed-not-planned";
    fix.nextStep = "Closed as not planned. Decide by hand whether the entry is declined.";
    return;
  }
  const events = (await get(`repos/${owner}/${repo}/issues/${number}/events?per_page=100`)) as Array<{
    event: string;
    commit_id: string | null;
  }>;
  const closedBy = events.length < 100 ? events.findLast(e => e.event === "closed")?.commit_id : undefined;
  if (closedBy) {
    await resolveRelease(get, fix, closedBy);
  } else {
    fix.state = "closed-no-fix-commit";
    fix.nextStep = "Closed with no fix commit on record. Find the fixing pull request and track it in tools/checker/ledger/upstream.yaml.";
  }
}

export async function buildUpstreamReport(
  options: { repoRoot?: string; github?: GitHubGet } = {},
): Promise<UpstreamReport> {
  const { fixes, untracked } = collectTrackedFixes(options.repoRoot ?? repoRootDir());
  const get = options.github ?? defaultGitHubGet();
  const failures: string[] = [];
  for (const fix of fixes) {
    try {
      await resolveFix(get, fix);
    } catch (err) {
      fix.state = "lookup-failed";
      fix.error = err instanceof Error ? err.message : String(err);
      fix.nextStep = "Lookup failed. State unknown.";
      fix.retest = undefined;
      failures.push(`${fix.url}: ${fix.error}`);
    }
  }
  return { fixes, untracked, failures };
}

function usedBy(fix: TrackedFix): string {
  return fix.uses
    .map((u) => u.kind === "ledger"
      ? `\`${u.cell}\` ${u.entryId} (${u.status})`
      : u.what + (u.replaces ? ` ([replaces closed PR](${u.replaces}))` : ""))
    .join("<br>");
}

export function formatUpstreamReport(report: UpstreamReport): string {
  const cell = (s: string | undefined) => (s ?? "").replaceAll("|", "\\|");
  const lines = [
    "# Upstream fixes",
    "",
    "A release is a candidate for a retest. Keep the ledger entry until the example passes without the workaround.",
    "",
    "| Fix | State | Used by | Next step |",
    "| --- | --- | --- | --- |",
  ];
  for (const fix of report.fixes) {
    const name = `[${fix.ref.repo}#${fix.ref.number}](${fix.url})${fix.title ? ` ${cell(fix.title)}` : ""}`;
    lines.push(
      `| ${name} | ${fix.draft ? "draft" : fix.state ?? ""} | ${usedBy(fix)} | ${cell(fix.error ? `${fix.nextStep} ${fix.error}` : fix.nextStep)} |`,
    );
  }
  const released = report.fixes.filter((f) => f.retest && f.retest.length > 0);
  if (released.length > 0) {
    lines.push("", "## Retest", "");
    for (const fix of released) {
      lines.push(`- [${fix.ref.repo}#${fix.ref.number}](${fix.url}) in ${fix.latestStable}:`);
      for (const step of fix.retest ?? []) lines.push(`  - ${step}`);
    }
  }
  if (report.untracked.length > 0) {
    lines.push("", "## Not checked (not an issue or pull request link)", "");
    for (const u of report.untracked) lines.push(`- ${u.where}: ${u.tracking}`);
  }
  return `${lines.join("\n")}\n`;
}

export async function runLedgerWatch(options: { repoRoot?: string; github?: GitHubGet; retest?: boolean } = {}): Promise<UpstreamReport> {
  const report = await buildUpstreamReport(options);
  let markdown = formatUpstreamReport(report);
  if (options.retest) {
    const results = report.fixes.flatMap(fix => {
      if (fix.state !== "released-needs-verification" || !fix.latestStable) return [];
      const version = fix.latestStable.replace(/^v/, "");
      return fix.uses.map(use => {
        const label = use.kind === "ledger" ? use.cell : use.probe?.cell ?? use.what;
        const result = retestRelease(options.repoRoot ?? repoRootDir(), version, REPO_COLUMNS[fix.ref.repo] ?? [], use);
        if (result.failed) report.failures.push(`${fix.url} ${label}: ${result.detail}`);
        return `- [${fix.ref.repo}#${fix.ref.number}](${fix.url}) ${version} · ${label} · ${result.detail}`;
      });
    });
    markdown += "\n## Isolated emulated checks\n\n" +
      (results.join("\n") || "No release candidates found.") + "\n";
  }
  console.log(markdown);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown, "utf8");
  if (report.failures.length > 0) {
    throw new Error(`upstream-watch could not verify ${report.failures.length} item(s): ${report.failures.join("; ")}`);
  }
  return report;
}
