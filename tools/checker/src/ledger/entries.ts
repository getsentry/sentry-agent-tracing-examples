import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";

export interface ExpectedFailureSpec {
  check: string;
  ledger: string;
  hosted?: "required";
  frontend?: "blank-reply";
  /** When set, the failure is expected only if the check reports exactly these as missing, or a subset. */
  missing?: string[];
}

export type LedgerClass = "app" | "sdk" | "framework" | "product";
export type LedgerStatus =
  | "app-choice"
  | "worked-around"
  | "visible"
  | "fixed-upstream"
  | "declined"
  | "todo";

export interface LedgerEntry {
  id: string;
  what: string;
  why: string;
  class: LedgerClass;
  owner: string;
  tracking?: string;
  status: LedgerStatus;
  checks: string[];
  since: string;
}

export const ledgerDir = "tools/checker/ledger/apps/";

export function ledgerPath(id: string): string {
  return `${ledgerDir}${id}.yaml`;
}

export function readLedger(repoRoot: string, id: string): { ledger?: LedgerEntry[]; expectedFailures: ExpectedFailureSpec[] } {
  const file = path.join(repoRoot, ledgerPath(id));
  if (id.startsWith("../") || !fs.existsSync(file)) return { expectedFailures: [] };
  const { entries, "expected-failures": exceptions = [] } = YAML.parse(fs.readFileSync(file, "utf8"));
  if (!Array.isArray(entries) || !Array.isArray(exceptions)) throw new Error(`Invalid checker ledger: ${file}`);

  const expectedFailures = exceptions.map((item, idx): ExpectedFailureSpec => {
    const obj = item as Record<string, unknown>;
    if (typeof obj?.check !== "string" || !obj.check.trim() || typeof obj.ledger !== "string" || !obj.ledger.trim()) {
      throw new Error(`Missing check or ledger in ${file} at index ${idx}`);
    }
    if (obj.hosted !== undefined && obj.hosted !== "required") throw new Error(`Expected hosted: required in ${file} at index ${idx}`);
    if (obj.frontend !== undefined && obj.frontend !== "blank-reply") throw new Error(`Expected frontend: blank-reply in ${file} at index ${idx}`);
    const missing =
      typeof obj.missing === "string" ? [obj.missing] : Array.isArray(obj.missing) ? obj.missing.map(String) : undefined;
    return {
      check: obj.check,
      ledger: obj.ledger,
      ...(obj.hosted ? { hosted: obj.hosted } : {}),
      ...(obj.frontend ? { frontend: obj.frontend } : {}),
      ...(missing ? { missing } : {}),
    };
  });

  const ledger = entries.map((raw): LedgerEntry => {
    const obj = raw as Record<string, unknown>;
    return {
      id: typeof obj.id === "string" ? obj.id : "",
      what: typeof obj.what === "string" ? obj.what : "",
      why: typeof obj.why === "string" ? obj.why : "",
      class: (typeof obj.class === "string" ? obj.class : "") as LedgerClass,
      owner: typeof obj.owner === "string" ? obj.owner : "",
      ...(typeof obj.tracking === "string" ? { tracking: obj.tracking } : {}),
      status: (typeof obj.status === "string" ? obj.status : "") as LedgerStatus,
      checks: Array.isArray(obj.checks) ? obj.checks.map(String) : [],
      since:
        obj.since instanceof Date
          ? obj.since.toISOString().slice(0, 10)
          : typeof obj.since === "string"
            ? obj.since
            : "",
    };
  });
  return { ledger, expectedFailures };
}
