import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { checkerRootDir } from "./conventions/sync.ts";
import type { EmulateRulesPayload } from "./emulate/server.ts";

export interface ScenarioSpec {
  name: string;
  run: string;
  turns: number;
  conversations?: string[];
  modes?: Array<"emulated" | "live">;
}

export interface UpstreamSpec {
  name: string;
  env: string;
  url: string;
}

export interface PrivacyPatternSpec {
  pattern: string;
  off?: string;
  on?: string;
  seeded?: string[];
}

export interface ExpectedFailureSpec {
  check: string;
  ledger: string;
  hosted?: "required";
  frontend?: "blank-reply";
  /** When set, the failure is expected only if the check reports exactly these as missing, or a subset. */
  missing?: string[];
}

export type Routing = { choice: string; gate?: { field: string; minimum: number } };

export interface ExampleManifest {
  row: string;
  column: string;
  framework: string;
  sdk: string;
  agents: string[];
  entry: string;
  baseline: string[];
  evidence: "turn" | "decision" | "task";
  delegation?: "cross-process";
  transport?: "otlp";
  mcpClient?: "shared";
  routing?: Routing;
  tools?: "all" | "subset";
  scenarios: Record<string, ScenarioSpec>;
  ci: "emulated" | "live-only";
  emulate: string[];
  upstreams: Record<string, UpstreamSpec>;
  privacy: PrivacyPatternSpec[];
  expectedFailures: ExpectedFailureSpec[];
  sentryProject?: string;
}

export interface DiscoveredCell {
  id: string;
  relPath: string;
  absPath: string;
  manifest: ExampleManifest;
}

export function repoRootDir(rootDir = checkerRootDir()): string {
  return path.resolve(rootDir, "../..");
}

export function resolveCellDir(cellArg: string, repoRoot = repoRootDir()): string {
  const cleaned = cellArg.replace(/\/+$/, "");
  const candidates = [
    path.resolve(repoRoot, cleaned),
    path.resolve(repoRoot, "examples", cleaned),
    path.resolve(process.cwd(), cleaned),
  ];
  for (const cand of candidates) {
    if (fs.existsSync(path.join(cand, "example.yaml"))) {
      return cand;
    }
  }
  throw new Error(`Could not find example.yaml for cell "${cellArg}"`);
}

function asNonEmptyString(val: unknown, label: string): string {
  if (typeof val !== "string" || val.trim() === "") {
    throw new Error(`Invalid ${label} in example.yaml: expected non-empty string`);
  }
  return val;
}

function asStringArray(val: unknown, label: string): string[] {
  if (!Array.isArray(val)) {
    throw new Error(`Invalid ${label} in example.yaml: expected array`);
  }
  return val.map((item, idx) => asNonEmptyString(item, `${label}[${idx}]`));
}

export function loadExampleManifest(cellDir: string): ExampleManifest {
  const manifestPath = path.join(cellDir, "example.yaml");
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Missing ${manifestPath}`);
  }
  const raw = YAML.parse(fs.readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`Invalid YAML object in ${manifestPath}`);
  }

  const rawScenarios = raw.scenarios as Record<string, unknown> | undefined;
  if (!rawScenarios || typeof rawScenarios !== "object" || Array.isArray(rawScenarios)) {
    throw new Error(`Missing scenarios map in ${manifestPath}`);
  }
  const scenarios: Record<string, ScenarioSpec> = {};
  for (const [name, entry] of Object.entries(rawScenarios)) {
    if (!entry || typeof entry !== "object") {
      throw new Error(`Invalid scenario "${name}" in ${manifestPath}`);
    }
    const obj = entry as Record<string, unknown>;
    const turns = Number(obj.turns);
    if (!Number.isInteger(turns) || turns < 1) {
      throw new Error(`Invalid scenarios.${name}.turns in ${manifestPath}: expected positive integer`);
    }
    let modes: Array<"emulated" | "live"> | undefined;
    if (obj.modes !== undefined) {
      if (!Array.isArray(obj.modes)) {
        throw new Error(`Invalid scenarios.${name}.modes in ${manifestPath}`);
      }
      modes = obj.modes.map((m) => {
        if (m !== "emulated" && m !== "live") {
          throw new Error(`Invalid mode "${String(m)}" in scenarios.${name}.modes`);
        }
        return m;
      });
    }
    const conversations = obj.conversations === undefined ? undefined :
      asStringArray(obj.conversations, `scenarios.${name}.conversations`);
    if (conversations && conversations.length !== turns) {
      throw new Error(`Expected one conversation label per turn in ${name}`);
    }
    scenarios[name] = {
      conversations,
      name,
      run: asNonEmptyString(obj.run, `scenarios.${name}.run`),
      turns,
      ...(modes ? { modes } : {}),
    };
  }

  const rawUpstreams = (raw.upstreams as Record<string, unknown> | undefined) ?? {};
  const upstreams: Record<string, UpstreamSpec> = {};
  for (const [name, val] of Object.entries(rawUpstreams)) {
    if (!val || typeof val !== "object") {
      throw new Error(`Invalid upstreams.${name} in ${manifestPath}`);
    }
    const u = val as Record<string, unknown>;
    upstreams[name] = {
      name,
      env: asNonEmptyString(u.env, `upstreams.${name}.env`),
      url: asNonEmptyString(u.url, `upstreams.${name}.url`),
    };
  }

  const rawPrivacy = Array.isArray(raw.privacy) ? raw.privacy : [];
  const privacy: PrivacyPatternSpec[] = rawPrivacy.map((item, idx) => {
    const obj = item as Record<string, unknown>;
    return {
      pattern: asNonEmptyString(obj.pattern, `privacy[${idx}].pattern`),
      ...(typeof obj.off === "string" ? { off: obj.off } : {}),
      ...(typeof obj.on === "string" ? { on: obj.on } : {}),
      ...(Array.isArray(obj.seeded) ? { seeded: obj.seeded.map(String) } : {}),
    };
  });

  const rawExpectedFailures = Array.isArray(raw["expected-failures"])
    ? raw["expected-failures"]
    : [];
  const expectedFailures: ExpectedFailureSpec[] = rawExpectedFailures.map((item, idx) => {
    const obj = item as Record<string, unknown>;
    if (obj.hosted !== undefined && obj.hosted !== "required") throw new Error("Expected hosted: required");
    if (obj.frontend !== undefined && obj.frontend !== "blank-reply") throw new Error("Expected frontend: blank-reply");
    const missing =
      typeof obj.missing === "string" ? [obj.missing] : Array.isArray(obj.missing) ? obj.missing.map(String) : undefined;
    return {
      check: asNonEmptyString(obj.check, `expected-failures[${idx}].check`),
      ledger: asNonEmptyString(obj.ledger, `expected-failures[${idx}].ledger`),
      ...(obj.hosted ? { hosted: obj.hosted } : {}),
      ...(obj.frontend ? { frontend: obj.frontend } : {}),
      ...(missing ? { missing } : {}),
    };
  });

  const { evidence, delegation } = raw;
  if (evidence !== "turn" && evidence !== "task" && evidence !== "decision") {
    throw new Error(`Expected evidence: turn, task or decision in ${manifestPath}`);
  }
  if (delegation !== undefined && (delegation !== "cross-process" || evidence !== "task")) {
    throw new Error("Cross-process delegation requires task evidence");
  }
  let routing: Routing | undefined;
  if (evidence === "decision") {
    const rule = raw.routing as Routing | undefined;
    routing = { choice: asNonEmptyString(rule?.choice, "routing.choice") };
    if (rule?.gate !== undefined) {
      const { field, minimum } = rule.gate;
      if (!Number.isFinite(minimum) || minimum < 0 || minimum > 1) throw new Error("Invalid routing.gate.minimum");
      routing.gate = { field: asNonEmptyString(field, "routing.gate.field"), minimum };
    }
  }
  const tools = raw.tools;
  if (tools !== undefined && (evidence === "decision" || (tools !== "all" && tools !== "subset"))) {
    throw new Error("Use tools: all or subset on a turn or task");
  }
  const transport = raw.transport;
  if (transport !== undefined && transport !== "otlp") throw new Error("Use transport: otlp or omit it for envelopes");
  const mcpClient = raw["mcp-client"];
  if (mcpClient !== undefined && (mcpClient !== "shared" || raw.row !== "mcp")) {
    throw new Error("Use mcp-client: shared only for MCP servers");
  }
  const ciRaw = raw.ci ?? "emulated";
  if (ciRaw !== "emulated" && ciRaw !== "live-only") {
    throw new Error(`Invalid ci "${String(ciRaw)}" in ${manifestPath}`);
  }

  return {
    row: asNonEmptyString(raw.row, "row"),
    column: asNonEmptyString(raw.column, "column"),
    framework: asNonEmptyString(raw.framework, "framework"),
    sdk: asNonEmptyString(raw.sdk, "sdk"),
    agents: Array.isArray(raw.agents) ? raw.agents.map(String) : [],
    entry: asNonEmptyString(raw.entry, "entry"),
    baseline: asStringArray(raw.baseline ?? [], "baseline"),
    scenarios,
    evidence,
    delegation,
    transport,
    mcpClient,
    routing,
    tools,
    ci: ciRaw,
    emulate: Array.isArray(raw.emulate) ? raw.emulate.map(String) : ["ai"],
    upstreams,
    privacy,
    expectedFailures,
    ...(typeof raw["sentry-project"] === "string"
      ? { sentryProject: raw["sentry-project"] }
      : {}),
  };
}

// Top-level emulate.yaml keys that seed an emulated service instead of naming a scenario.
// They use emulate's own seed format, e.g. `slack:` takes @emulators/slack's SlackSeedConfig.
const EMULATE_SEED_KEYS = new Set(["slack", "github"]);

export function loadEmulateSeeds(cellDir: string): {
  slack?: Record<string, unknown>;
  github?: Record<string, unknown>;
} {
  const emulatePath = path.join(cellDir, "emulate.yaml");
  if (!fs.existsSync(emulatePath)) return {};
  const raw = YAML.parse(fs.readFileSync(emulatePath, "utf8")) as Record<string, unknown> | null;
  const out: { slack?: Record<string, unknown>; github?: Record<string, unknown> } = {};
  for (const key of ["slack", "github"] as const) {
    const seed = raw?.[key];
    if (seed && typeof seed === "object" && !Array.isArray(seed)) out[key] = seed as Record<string, unknown>;
  }
  return out;
}

export function loadEmulateYaml(cellDir: string): Record<string, EmulateRulesPayload> {
  const emulatePath = path.join(cellDir, "emulate.yaml");
  if (!fs.existsSync(emulatePath)) {
    throw new Error(`Missing ${emulatePath}`);
  }
  const raw = YAML.parse(fs.readFileSync(emulatePath, "utf8")) as Record<string, unknown>;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`Invalid YAML object in ${emulatePath}`);
  }

  const rawScenarios =
    raw.scenarios && typeof raw.scenarios === "object" && !Array.isArray(raw.scenarios)
      ? (raw.scenarios as Record<string, unknown>)
      : raw;

  const out: Record<string, EmulateRulesPayload> = {};
  for (const [scenarioName, val] of Object.entries(rawScenarios)) {
    if (EMULATE_SEED_KEYS.has(scenarioName)) continue;
    if (Array.isArray(val)) {
      out[scenarioName] = {
        strict: true,
        rules: val as Array<Record<string, unknown>>,
      };
    } else if (val && typeof val === "object") {
      const obj = val as Record<string, unknown>;
      out[scenarioName] = {
        ...(obj.timing ? { timing: obj.timing as EmulateRulesPayload["timing"] } : {}),
        ...(obj.random ? { random: obj.random as EmulateRulesPayload["random"] } : {}),
        ...(Array.isArray(obj.models) ? { models: obj.models.map(String) } : {}),
        strict: true,
        rules: Array.isArray(obj.rules) ? (obj.rules as Array<Record<string, unknown>>) : [],
      };
    }
  }
  return out;
}

export function discoverCells(repoRoot = repoRootDir()): DiscoveredCell[] {
  const cells: DiscoveredCell[] = [];
  const examplesDir = path.join(repoRoot, "examples");
  if (fs.existsSync(examplesDir)) {
    const rowDirs = fs
      .readdirSync(examplesDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const rowDir of rowDirs) {
      const rowPath = path.join(examplesDir, rowDir.name);
      const cellDirs = fs
        .readdirSync(rowPath, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .sort((a, b) => a.name.localeCompare(b.name));
      for (const cellDir of cellDirs) {
        const absPath = path.join(rowPath, cellDir.name);
        if (!fs.existsSync(path.join(absPath, "example.yaml"))) continue;
        const manifest = loadExampleManifest(absPath);
        cells.push({
          id: `${rowDir.name}/${cellDir.name}`,
          relPath: path.posix.join("examples", rowDir.name, cellDir.name),
          absPath,
          manifest,
        });
      }
    }
  }

  // Also check top-level directories with example.yaml (e.g., mistral-support if enrolled).
  for (const entry of fs.readdirSync(repoRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === "examples" || entry.name === "tools" || entry.name.startsWith(".")) {
      continue;
    }
    const absPath = path.join(repoRoot, entry.name);
    if (!fs.existsSync(path.join(absPath, "example.yaml"))) continue;
    const manifest = loadExampleManifest(absPath);
    cells.push({
      id: entry.name,
      relPath: entry.name,
      absPath,
      manifest,
    });
  }

  return cells;
}

function normalizePythonPkg(name: string): string {
  return name.split("[")[0].trim().toLowerCase().replace(/[-_.]+/g, "-");
}

function parseTomlPackageVersion(content: string, pkgName: string, normalize = false): string | undefined {
  const blocks = content.split(/^\[\[package\]\]/m).slice(1);
  const target = normalize ? normalizePythonPkg(pkgName) : pkgName;
  for (const block of blocks) {
    const nameMatch = /^\s*name\s*=\s*"([^"]+)"/m.exec(block);
    const verMatch = /^\s*version\s*=\s*"([^"]+)"/m.exec(block);
    if (!nameMatch || !verMatch) continue;
    const foundName = normalize ? normalizePythonPkg(nameMatch[1]) : nameMatch[1];
    if (foundName === target) return verMatch[1];
  }
  return undefined;
}

function parseGoModVersion(goModText: string, moduleName: string): string | undefined {
  const escaped = moduleName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|\\s)${escaped}\\s+(v?[^\\s/]+)`, "m").exec(goModText);
  return match ? match[1] : undefined;
}

export function readLockedSdkVersion(cellDir: string, manifest: ExampleManifest): string | undefined {
  if (manifest.column === "js") {
    const pnpmLockPath = path.join(cellDir, "pnpm-lock.yaml");
    if (fs.existsSync(pnpmLockPath)) {
      const lock = YAML.parse(fs.readFileSync(pnpmLockPath, "utf8")) as {
        importers?: Record<
          string,
          {
            dependencies?: Record<string, { version?: string }>;
            devDependencies?: Record<string, { version?: string }>;
          }
        >;
      };
      const rootImporter = lock?.importers?.["."];
      const rawVersion =
        rootImporter?.dependencies?.[manifest.sdk]?.version ??
        rootImporter?.devDependencies?.[manifest.sdk]?.version;
      if (rawVersion) {
        return rawVersion.split("(")[0];
      }
    }
    const pkgLockPath = path.join(cellDir, "package-lock.json");
    if (fs.existsSync(pkgLockPath)) {
      const lock = JSON.parse(fs.readFileSync(pkgLockPath, "utf8")) as {
        packages?: Record<string, { version?: string }>;
      };
      return lock.packages?.[`node_modules/${manifest.sdk}`]?.version;
    }
    return undefined;
  }

  if (manifest.column === "python") {
    const uvLockPath = path.join(cellDir, "uv.lock");
    if (!fs.existsSync(uvLockPath)) return undefined;
    return parseTomlPackageVersion(fs.readFileSync(uvLockPath, "utf8"), manifest.sdk, true);
  }

  if (manifest.column === "laravel" || manifest.column === "php") {
    const composerLockPath = path.join(cellDir, "composer.lock");
    if (!fs.existsSync(composerLockPath)) return undefined;
    const lock = JSON.parse(fs.readFileSync(composerLockPath, "utf8")) as {
      packages?: Array<{ name?: string; version?: string }>;
      "packages-dev"?: Array<{ name?: string; version?: string }>;
    };
    const allPkgs = [...(lock.packages ?? []), ...(lock["packages-dev"] ?? [])];
    const target = manifest.sdk.toLowerCase();
    const match = allPkgs.find((p) => p.name?.toLowerCase() === target);
    return match?.version ? match.version.replace(/^v/, "") : undefined;
  }

  if (manifest.column === "go") {
    const goModPath = path.join(cellDir, "go.mod");
    const goSumPath = path.join(cellDir, "go.sum");
    if (!fs.existsSync(goModPath) || !fs.existsSync(goSumPath)) return undefined;
    return parseGoModVersion(fs.readFileSync(goModPath, "utf8"), manifest.sdk);
  }

  if (manifest.column === "rust") {
    const cargoLockPath = path.join(cellDir, "Cargo.lock");
    if (!fs.existsSync(cargoLockPath)) return undefined;
    return parseTomlPackageVersion(fs.readFileSync(cargoLockPath, "utf8"), manifest.sdk, false);
  }

  return undefined;
}

export function readInstalledSdkVersion(cellDir: string, manifest: ExampleManifest): string | undefined {
  if (manifest.column === "js") {
    const pkgJsonPath = path.join(cellDir, "node_modules", manifest.sdk, "package.json");
    if (fs.existsSync(pkgJsonPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8")) as { version?: string };
      return pkg.version;
    }
    return undefined;
  }

  if (manifest.column === "python") {
    const target = normalizePythonPkg(manifest.sdk);
    const venvRoots = [
      process.env.VIRTUAL_ENV,
      path.join(cellDir, ".venv"),
    ].filter((p): p is string => Boolean(p && fs.existsSync(p)));

    for (const venv of venvRoots) {
      const libDirs = ["lib", "lib64"].map((d) => path.join(venv, d)).filter((d) => fs.existsSync(d));
      const siteDirs: string[] = [path.join(venv, "Lib", "site-packages")];
      for (const libDir of libDirs) {
        for (const pyDir of fs.readdirSync(libDir)) {
          if (pyDir.startsWith("python")) {
            siteDirs.push(path.join(libDir, pyDir, "site-packages"));
          }
        }
      }
      for (const siteDir of siteDirs) {
        if (!fs.existsSync(siteDir)) continue;
        for (const entry of fs.readdirSync(siteDir)) {
          if (!entry.endsWith(".dist-info")) continue;
          const metaPath = path.join(siteDir, entry, "METADATA");
          if (!fs.existsSync(metaPath)) continue;
          const meta = fs.readFileSync(metaPath, "utf8");
          const nameMatch = /^Name:\s*(.+)$/m.exec(meta);
          const verMatch = /^Version:\s*(.+)$/m.exec(meta);
          if (nameMatch && verMatch && normalizePythonPkg(nameMatch[1]) === target) {
            return verMatch[1].trim();
          }
        }
      }
    }
    return undefined;
  }

  if (manifest.column === "laravel" || manifest.column === "php") {
    const installedPath = path.join(cellDir, "vendor", "composer", "installed.json");
    if (!fs.existsSync(installedPath)) return undefined;
    const raw = JSON.parse(fs.readFileSync(installedPath, "utf8")) as
      | Array<{ name?: string; version?: string }>
      | { packages?: Array<{ name?: string; version?: string }> };
    const pkgs = Array.isArray(raw) ? raw : (raw.packages ?? []);
    const target = manifest.sdk.toLowerCase();
    const match = pkgs.find((p) => p.name?.toLowerCase() === target);
    return match?.version ? match.version.replace(/^v/, "") : undefined;
  }

  if (manifest.column === "go") {
    const vendorModules = path.join(cellDir, "vendor", "modules.txt");
    if (fs.existsSync(vendorModules)) {
      const linePrefix = `# ${manifest.sdk} `;
      for (const line of fs.readFileSync(vendorModules, "utf8").split(/\r?\n/)) {
        if (line.startsWith(linePrefix)) {
          return line.slice(linePrefix.length).trim().split(/\s+/)[0];
        }
      }
    }
    try {
      const out = execFileSync("go", ["list", "-m", "-f", "{{.Version}}", manifest.sdk], {
        cwd: cellDir,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
      if (out) return out;
    } catch {
      // go binary or module not downloaded yet
    }
    return undefined;
  }

  if (manifest.column === "rust") {
    try {
      const rustHost = execFileSync("rustc", ["-vV"], { cwd: cellDir, encoding: "utf8" }).match(/^host: (.+)$/m)?.[1];
      if (!rustHost) return undefined;
      const out = execFileSync(
        "cargo",
        ["metadata", "--format-version", "1", "--filter-platform", rustHost, "--offline", "--locked"],
        { cwd: cellDir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 16 * 1024 * 1024 },
      );
      const parsed = JSON.parse(out) as { packages?: Array<{ name?: string; version?: string }> };
      const match = parsed.packages?.find((p) => p.name === manifest.sdk);
      if (match?.version) return match.version;
    } catch {
      // cargo binary or offline metadata unavailable
    }
    return undefined;
  }

  return undefined;
}
