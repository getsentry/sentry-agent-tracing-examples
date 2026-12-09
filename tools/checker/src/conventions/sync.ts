import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface OpSpec {
  name: string;
  description?: string;
  deprecated: boolean;
  replacement?: string;
  note?: string;
}

export interface DeprecatedAttributeSpec {
  key: string;
  replacement: string | null;
  status: string | null;
  reason?: string;
}

export interface ConventionsSnapshot {
  repo: string;
  commit: string;
  generatedAt: string;
  genAiOps: OpSpec[];
  mcpOps: OpSpec[];
  modelCallOperations: string[];
  deprecatedAttributes: Record<string, DeprecatedAttributeSpec>;
}

interface PackageMeta {
  sentryConventions?: {
    repo?: string;
    commit?: string;
  };
}

interface RawOpFile {
  fields?: Array<{
    name?: string;
    description?: string;
    deprecation?: {
      replacement?: string;
      note?: string;
    };
  }>;
}

interface RawAttributeFile {
  key?: string;
  deprecation?: {
    _status?: string | null;
    replacement?: string | null;
    reason?: string;
  };
}

const MODEL_CALL_OPERATION_NAMES = [
  "chat",
  "generate_content",
  "text_completion",
  "embeddings",
  "decide",
  "extract",
  "evaluate",
];

export function checkerRootDir(): string {
  return path.resolve(import.meta.dirname, "../..");
}

function readPackageConventionsMeta(rootDir: string): { repo: string; commit: string } {
  const pkgPath = path.join(rootDir, "package.json");
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as PackageMeta;
  const repo = pkg.sentryConventions?.repo;
  const commit = pkg.sentryConventions?.commit;
  if (!repo || !commit) {
    throw new Error(`Missing sentryConventions.repo or sentryConventions.commit in ${pkgPath}`);
  }
  return { repo, commit };
}

function parseOpFile(filePath: string): OpSpec[] {
  const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as RawOpFile;
  const ops: OpSpec[] = [];
  for (const field of raw.fields ?? []) {
    if (!field.name) continue;
    ops.push({
      name: field.name,
      ...(field.description ? { description: field.description } : {}),
      deprecated: Boolean(field.deprecation),
      ...(field.deprecation?.replacement ? { replacement: field.deprecation.replacement } : {}),
      ...(field.deprecation?.note ? { note: field.deprecation.note } : {}),
    });
  }
  return ops.sort((a, b) => a.name.localeCompare(b.name));
}

function collectDeprecatedAttributes(dirPath: string, out: Record<string, DeprecatedAttributeSpec>): void {
  if (!fs.existsSync(dirPath)) return;
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      collectDeprecatedAttributes(full, out);
      continue;
    }
    if (!entry.name.endsWith(".json")) continue;
    const raw = JSON.parse(fs.readFileSync(full, "utf8")) as RawAttributeFile;
    if (!raw.key || !raw.deprecation) continue;
    out[raw.key] = {
      key: raw.key,
      replacement: raw.deprecation.replacement ?? null,
      status: raw.deprecation._status ?? null,
      ...(raw.deprecation.reason ? { reason: raw.deprecation.reason } : {}),
    };
  }
}

export async function syncConventions(rootDir = checkerRootDir()): Promise<ConventionsSnapshot> {
  const { repo, commit } = readPackageConventionsMeta(rootDir);
  const url = `https://codeload.github.com/${repo}/tar.gz/${commit}`;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to fetch ${url}: HTTP ${response.status}`);
  }
  const tarballBuffer = Buffer.from(await response.arrayBuffer());
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sentry-conventions-"));

  try {
    const tgzPath = path.join(tmpDir, "conventions.tgz");
    fs.writeFileSync(tgzPath, tarballBuffer);
    execFileSync("tar", ["-xzf", tgzPath, "-C", tmpDir], { stdio: "pipe" });

    const extractedDirs = fs
      .readdirSync(tmpDir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => path.join(tmpDir, e.name));
    if (extractedDirs.length !== 1) {
      throw new Error(`Unexpected extracted layout in ${tmpDir}`);
    }
    const modelDir = path.join(extractedDirs[0], "model");
    const genAiOps = parseOpFile(path.join(modelDir, "op", "gen_ai.json"));
    const mcpOps = parseOpFile(path.join(modelDir, "op", "mcp.json"));

    const deprecatedAttributesUnsorted: Record<string, DeprecatedAttributeSpec> = {};
    collectDeprecatedAttributes(path.join(modelDir, "attributes", "gen_ai"), deprecatedAttributesUnsorted);
    collectDeprecatedAttributes(path.join(modelDir, "attributes", "mcp"), deprecatedAttributesUnsorted);

    const deprecatedAttributes: Record<string, DeprecatedAttributeSpec> = {};
    for (const key of Object.keys(deprecatedAttributesUnsorted).sort()) {
      deprecatedAttributes[key] = deprecatedAttributesUnsorted[key];
    }

    const genAiOpNames = new Set(genAiOps.map((o) => o.name));
    for (const opName of MODEL_CALL_OPERATION_NAMES) {
      if (!genAiOpNames.has(`gen_ai.${opName}`)) {
        throw new Error(`Expected gen_ai.${opName} in ${repo}@${commit} model/op/gen_ai.json`);
      }
    }

    const snapshot: ConventionsSnapshot = {
      repo,
      commit,
      generatedAt: "2026-12-06",
      genAiOps,
      mcpOps,
      modelCallOperations: MODEL_CALL_OPERATION_NAMES,
      deprecatedAttributes,
    };

    const outPath = path.join(rootDir, "conventions", "sentry-conventions.json");
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");
    return snapshot;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const snapshot = await syncConventions();
  console.log(
    `Synced ${snapshot.repo}@${snapshot.commit.slice(0, 7)}: ${snapshot.genAiOps.length} gen_ai ops, ${snapshot.mcpOps.length} mcp ops, ${Object.keys(snapshot.deprecatedAttributes).length} deprecated attributes.`,
  );
}
