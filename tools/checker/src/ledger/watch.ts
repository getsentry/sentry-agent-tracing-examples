import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { discoverCells, repoRootDir } from "../manifest.ts";
import { loadSentryManualYaml } from "./lint.ts";

export interface UpstreamStatusChange {
  cell: string;
  entryId: string;
  tracking: string;
  newStatus: "fixed-upstream" | "declined";
  reason: string;
}

function parseGitHubTrackingUrl(url: string): {
  owner: string;
  repo: string;
  kind: "issues" | "pulls";
  number: string;
} | undefined {
  const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/(issues|pull)\/(\d+)/.exec(url);
  if (!match) return undefined;
  return {
    owner: match[1],
    repo: match[2],
    kind: match[3] === "pull" ? "pulls" : "issues",
    number: match[4],
  };
}

export type QueryGitHubItemResult =
  | { ok: true; state: string; stateReason?: string; merged?: boolean }
  | { ok: false; error: string };

function queryGitHubItemState(ref: {
  owner: string;
  repo: string;
  kind: "issues" | "pulls";
  number: string;
}): QueryGitHubItemResult {
  try {
    const endpoint = `repos/${ref.owner}/${ref.repo}/${ref.kind}/${ref.number}`;
    const raw = execFileSync(
      "gh",
      ["api", endpoint, "--jq", "{state: .state, state_reason: .state_reason, merged: .merged}"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    const parsed = JSON.parse(raw) as {
      state?: string;
      state_reason?: string | null;
      merged?: boolean | null;
    };
    if (!parsed.state) {
      return { ok: false, error: `GitHub API returned no state for ${endpoint}` };
    }
    return {
      ok: true,
      state: parsed.state,
      ...(parsed.state_reason ? { stateReason: parsed.state_reason } : {}),
      ...(typeof parsed.merged === "boolean" ? { merged: parsed.merged } : {}),
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function runLedgerWatch(
  options: {
    repoRoot?: string;
    queryItem?: (ref: {
      owner: string;
      repo: string;
      kind: "issues" | "pulls";
      number: string;
    }) => QueryGitHubItemResult;
  } = {},
): UpstreamStatusChange[] {
  const repoRoot = options.repoRoot ?? repoRootDir();
  const queryItem = options.queryItem ?? queryGitHubItemState;
  const cells = discoverCells(repoRoot);
  const changes: UpstreamStatusChange[] = [];
  const failures: string[] = [];

  for (const cell of cells) {
    const ledgerPath = path.join(cell.absPath, "sentry-manual.yaml");
    if (!fs.existsSync(ledgerPath)) continue;
    const entries = loadSentryManualYaml(cell.absPath);
    let modified = false;
    const rawItems = YAML.parse(fs.readFileSync(ledgerPath, "utf8")) as Array<Record<string, unknown>>;

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (!entry.tracking || entry.tracking.startsWith("draft:")) continue;
      if (entry.status !== "worked-around" && entry.status !== "visible") continue;
      const ghRef = parseGitHubTrackingUrl(entry.tracking);
      if (!ghRef) continue;

      const res = queryItem(ghRef);
      if (!res.ok) {
        failures.push(`${cell.id}/${entry.id} (${entry.tracking}): ${res.error}`);
        continue;
      }
      if (res.state !== "closed") continue;

      let newStatus: "fixed-upstream" | "declined";
      let reason: string;
      if (ghRef.kind === "pulls") {
        newStatus = res.merged ? "fixed-upstream" : "declined";
        reason = res.merged ? "merged" : "closed-unmerged";
      } else {
        newStatus = res.stateReason === "not_planned" ? "declined" : "fixed-upstream";
        reason = res.stateReason ?? "closed";
      }
      rawItems[i].status = newStatus;
      modified = true;
      changes.push({
        cell: cell.id,
        entryId: entry.id,
        tracking: entry.tracking,
        newStatus,
        reason,
      });
    }

    if (modified) {
      fs.writeFileSync(ledgerPath, YAML.stringify(rawItems), "utf8");
    }
  }

  for (const failure of failures) {
    console.error(`upstream-watch: lookup failed for ${failure}`);
  }
  if (failures.length > 0) {
    throw new Error(
      `upstream-watch failed to check ${failures.length} tracking item(s): ${failures.join("; ")}`,
    );
  }

  if (changes.length === 0) {
    console.log("upstream-watch: all tracked upstream issues/PRs remain open.");
  } else {
    for (const c of changes) {
      console.log(`upstream-watch: ${c.cell}/${c.entryId} -> ${c.newStatus} (${c.tracking}, ${c.reason})`);
    }
  }
  return changes;
}
