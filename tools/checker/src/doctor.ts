import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { checkerRootDir } from "./conventions/sync.ts";
import { loadContracts } from "./contracts/schema.ts";
import {
  loadEmulateYaml,
  loadExampleManifest,
  readInstalledSdkVersion,
  readLockedSdkVersion,
  resolveCellDir,
  type ExampleManifest,
} from "./manifest.ts";

export interface DoctorCheckItem {
  name: string;
  ok: boolean;
  detail: string;
}

export interface DoctorResult {
  ok: boolean;
  checks: DoctorCheckItem[];
  resolvedSdkVersion?: string;
}

const IGNORED_SCAN_DIRS = new Set([
  "node_modules",
  ".next",
  "dist",
  "build",
  ".git",
  "runs",
  "__pycache__",
  ".venv",
  "vendor",
  "target",
]);

function collectSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORED_SCAN_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectSourceFiles(full, out);
    } else if (/\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|py|php|go|rs)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function scanEnvVarsRead(cellDir: string, declaredNames: string[] = []): Set<string> {
  const found = new Set<string>();
  const files = collectSourceFiles(cellDir);
  const declared = declaredNames.filter((n) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(n));
  const envPattern = new RegExp(
    `\\b(?:SENTRY_DSN|NEXT_PUBLIC_SENTRY_DSN|MODEL_BASE_URL|OPENROUTER_API_KEY|OPENAI_BASE_URL|ANTHROPIC_BASE_URL|OTEL_EXPORTER_OTLP_TRACES_ENDPOINT|OTEL_EXPORTER_OTLP_TRACES_HEADERS|[A-Z][A-Z0-9_]*_BASE_URL${declared.map((n) => `|${n}`).join("")})\\b`,
    "g",
  );
  for (const file of files) {
    const content = fs.readFileSync(file, "utf8");
    for (const match of content.matchAll(envPattern)) {
      found.add(match[0]);
    }
  }
  return found;
}

const shellQuote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/** Installs an example's locked packages, from any folder. Takes the example's shell-quoted path. */
const INSTALL_COMMANDS: Record<string, (quotedDir: string) => string> = {
  js: (dir) => `pnpm --dir ${dir} install --frozen-lockfile`,
  python: (dir) => `uv sync --frozen --directory ${dir}`,
  laravel: (dir) => `composer install --working-dir ${dir}`,
  php: (dir) => `composer install --working-dir ${dir}`,
  go: (dir) => `go -C ${dir} build .`,
  rust: (dir) => `cargo build --locked --manifest-path ${dir}/Cargo.toml`,
};

export function doctorInstall(
  cellDir: string,
  options: { latest?: boolean; repoRoot?: string } = {},
): DoctorResult {
  const checks: DoctorCheckItem[] = [];
  let manifest: ExampleManifest;

  try {
    manifest = loadExampleManifest(cellDir, options.repoRoot);
    checks.push({
      name: "manifest-parses",
      ok: true,
      detail: `${manifest.row}/${manifest.column}-${manifest.framework} (${Object.keys(manifest.scenarios).length} scenarios)`,
    });
  } catch (error) {
    checks.push({
      name: "manifest-parses",
      ok: false,
      detail: error instanceof Error ? error.message : String(error),
    });
    return { ok: false, checks };
  }

  if (manifest.row === "rag") {
    const docker = spawnSync("docker", ["info"], { stdio: "ignore", timeout: 10_000 });
    checks.push({
      name: "docker-ready",
      ok: docker.status === 0,
      detail: docker.status === 0
        ? "Docker is available for pgvector"
        : "Start Docker and check that 'docker info' works before running this retrieval example.",
    });
  }

  const contracts = loadContracts();
  const rowContract = contracts.rowsById.get(manifest.row);
  const rowExists = Boolean(rowContract);
  checks.push({
    name: "row-contract-exists",
    ok: rowExists,
    detail: rowExists ? `Row "${manifest.row}" exists` : `Unknown row "${manifest.row}"`,
  });

  if (rowContract) {
    const requiredMode =
      manifest.ci === "live-only" ? "live" : manifest.ci === "emulated" ? "emulated" : undefined;
    const requiredScenarios = rowContract.scenarios.filter(
      (s) => manifest.ci !== "live-only" || !s.modes || s.modes.includes("live"),
    );
    const problems: string[] = [];
    for (const s of requiredScenarios) {
      const declared = manifest.scenarios[s.name];
      if (!declared) {
        problems.push(`${s.name} (missing)`);
        continue;
      }
      const contractAllowsMode = requiredMode ? !s.modes || s.modes.includes(requiredMode) : false;
      if (requiredMode && contractAllowsMode && declared.modes && !declared.modes.includes(requiredMode)) {
        problems.push(`${s.name} (excludes mode "${requiredMode}")`);
      }
    }
    checks.push({
      name: "row-scenarios-declared",
      ok: problems.length === 0,
      detail:
        problems.length === 0
          ? `All ${requiredScenarios.length} required scenario(s) for row "${manifest.row}" are declared`
          : `Invalid required scenario(s) for row "${manifest.row}": ${problems.join(", ")}`,
    });
  }

  // Privacy off/on references and CI mode eligibility
  const privacyRequiredMode =
    manifest.ci === "live-only" ? "live" : manifest.ci === "emulated" ? "emulated" : undefined;
  let privacyRefsOk = true;
  const privacyIssues: string[] = [];
  for (const p of manifest.privacy) {
    if (p.off) {
      const offScenario = manifest.scenarios[p.off];
      if (!offScenario) {
        privacyRefsOk = false;
        privacyIssues.push(`privacy "${p.pattern}" off="${p.off}" is not a declared scenario`);
      } else if (
        privacyRequiredMode &&
        offScenario.modes &&
        !offScenario.modes.includes(privacyRequiredMode)
      ) {
        privacyRefsOk = false;
        privacyIssues.push(
          `privacy "${p.pattern}" off="${p.off}" excludes mode "${privacyRequiredMode}"`,
        );
      }
    }
    if (p.pattern === "pii-redaction") {
      if (p.on !== "scrub-probe") {
        privacyRefsOk = false;
        privacyIssues.push(`privacy "pii-redaction" must declare on="scrub-probe"`);
      } else {
        const probeScenario = manifest.scenarios["scrub-probe"];
        if (!probeScenario) {
          privacyRefsOk = false;
          privacyIssues.push(`privacy "pii-redaction" on="scrub-probe" is not a declared scenario`);
        } else if (probeScenario.modes && !probeScenario.modes.includes("live")) {
          privacyRefsOk = false;
          privacyIssues.push(`privacy "pii-redaction" on="scrub-probe" excludes mode "live"`);
        }
      }
    } else if (p.on) {
      const onScenario = manifest.scenarios[p.on];
      if (!onScenario) {
        privacyRefsOk = false;
        privacyIssues.push(`privacy "${p.pattern}" on="${p.on}" is not a declared scenario`);
      } else if (
        privacyRequiredMode &&
        onScenario.modes &&
        !onScenario.modes.includes(privacyRequiredMode)
      ) {
        privacyRefsOk = false;
        privacyIssues.push(
          `privacy "${p.pattern}" on="${p.on}" excludes mode "${privacyRequiredMode}"`,
        );
      }
    }
  }
  checks.push({
    name: "privacy-scenarios-valid",
    ok: privacyRefsOk,
    detail: privacyRefsOk ? "All privacy scenario references exist" : privacyIssues.join("; "),
  });

  // Expected failure check IDs
  const invalidExpected = manifest.expectedFailures
    .map((ef) => ef.check)
    .filter((id) => !contracts.allCheckIds.has(id));
  checks.push({
    name: "expected-failure-checks-valid",
    ok: invalidExpected.length === 0,
    detail:
      invalidExpected.length === 0
        ? "All expected-failures reference valid check ids"
        : `Unknown check ids: ${invalidExpected.join(", ")}`,
  });

  // Emulate yaml validity if cell is emulated
  if (manifest.ci === "emulated") {
    try {
      const emulateMap = loadEmulateYaml(cellDir);
      const missingScenarios = Object.values(manifest.scenarios)
        .filter((s) => !s.modes || s.modes.includes("emulated"))
        .map((s) => s.name)
        .filter((name) => !emulateMap[name]);
      checks.push({
        name: "emulate-yaml-valid",
        ok: missingScenarios.length === 0,
        detail:
          missingScenarios.length === 0
            ? "emulate.yaml covers all emulated scenarios"
            : `emulate.yaml missing scenarios: ${missingScenarios.join(", ")}`,
      });
    } catch (error) {
      checks.push({
        name: "emulate-yaml-valid",
        ok: false,
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // Lockfile & installed SDK version
  const installedVersion = readInstalledSdkVersion(cellDir, manifest);
  if (options.latest) {
    checks.push({
      name: "sdk-installed-latest",
      ok: Boolean(installedVersion),
      detail: installedVersion
        ? `Resolved ${manifest.sdk}@${installedVersion} (latest mode)`
        : `Missing installed package ${manifest.sdk}`,
    });
  } else {
    const lockedVersion = readLockedSdkVersion(cellDir, manifest);
    checks.push({
      name: "lockfile-present",
      ok: Boolean(lockedVersion),
      detail: lockedVersion
        ? `Locked ${manifest.sdk}@${lockedVersion}`
        : `Could not read locked version of ${manifest.sdk}`,
    });
    checks.push({
      name: "sdk-matches-lock",
      ok: Boolean(lockedVersion && installedVersion && lockedVersion === installedVersion),
      detail:
        lockedVersion && lockedVersion === installedVersion
          ? `Installed ${manifest.sdk}@${installedVersion} matches lockfile (${lockedVersion})`
          : `Installed=${installedVersion ?? "missing"}, locked=${lockedVersion ?? "missing"}. Run: ${INSTALL_COMMANDS[manifest.column]?.(shellQuote(cellDir))}`,
    });
  }

  // Baseline files exist
  const missingBaseline = manifest.baseline.filter(
    (rel) => !fs.existsSync(path.join(cellDir, rel)),
  );
  checks.push({
    name: "baseline-files-exist",
    ok: missingBaseline.length === 0,
    detail:
      missingBaseline.length === 0
        ? `All ${manifest.baseline.length} baseline files exist`
        : `Missing baseline files: ${missingBaseline.join(", ")}`,
  });

  // Environment variables read in code
  const envVarsRead = scanEnvVarsRead(
    cellDir,
    Object.values(manifest.upstreams).map((u) => u.env),
  );
  const readsDsn =
    envVarsRead.has("SENTRY_DSN") ||
    envVarsRead.has("NEXT_PUBLIC_SENTRY_DSN") ||
    envVarsRead.has("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT");
  if (manifest.mcpClient === "shared") {
    const client = path.join(checkerRootDir(), "mcp-client");
    const installed = fs.existsSync(path.join(client, "node_modules", "@ai-sdk", "mcp"));
    checks.push({
      name: "mcp-client-installed",
      ok: installed,
      detail: installed ? "Shared agent installed" : "Run pnpm --dir tools/checker/mcp-client install --frozen-lockfile",
    });
    for (const key of scanEnvVarsRead(client)) envVarsRead.add(key);
  }
  if (fs.existsSync(path.join(cellDir, "collector.yaml"))) {
    const version = spawnSync("otelcol-contrib", ["--version"], { encoding: "utf8", timeout: 10000 });
    checks.push({
      name: "otel-collector",
      ok: version.status === 0,
      detail: version.status === 0 ? version.stdout.trim() : "Install otelcol-contrib and add it to PATH (see the example README)",
    });
  }
  const requiredModelEnvs =
    Object.values(manifest.upstreams).length > 0
      ? Object.values(manifest.upstreams).map((u) => u.env)
      : ["MODEL_BASE_URL"];
  const missingModelEnvs = requiredModelEnvs.filter((name) => !envVarsRead.has(name));

  checks.push({
    name: "reads-sentry-dsn",
    ok: readsDsn,
    detail: readsDsn
      ? "Cell reads Sentry DSN/OTLP endpoint from environment"
      : "Cell does not read SENTRY_DSN, NEXT_PUBLIC_SENTRY_DSN, or OTEL_EXPORTER_OTLP_TRACES_ENDPOINT",
  });
  checks.push({
    name: "reads-model-base-url",
    ok: missingModelEnvs.length === 0,
    detail:
      missingModelEnvs.length === 0
        ? `Cell reads ${requiredModelEnvs.join(", ")} from environment`
        : `Cell does not read required upstream env vars: ${missingModelEnvs.join(", ")}`,
  });

  return {
    ok: checks.every((c) => c.ok),
    checks,
    resolvedSdkVersion: installedVersion,
  };
}

export async function doctorRun(options: {
  mode: "emulated" | "live";
  receiverUrl: string;
  emulateUrl?: string;
  expectedRuleIds?: string[];
  passThroughUrls?: Record<string, string>;
  childEnv: Record<string, string>;
  upstreamEnvs: string[];
}): Promise<DoctorResult> {
  const checks: DoctorCheckItem[] = [];

  // 1. Receiver listening
  try {
    const res = await fetch(`${options.receiverUrl}/health`);
    checks.push({
      name: "receiver-listening",
      ok: res.ok,
      detail: res.ok
        ? `Receiver healthy at ${options.receiverUrl}`
        : `Receiver returned HTTP ${res.status}`,
    });
  } catch (error) {
    checks.push({
      name: "receiver-listening",
      ok: false,
      detail: `Receiver unreachable: ${error instanceof Error ? error.message : String(error)}`,
    });
  }

  // 2. Emulate or pass-through up
  if (options.mode === "emulated" && options.emulateUrl) {
    try {
      const res = await fetch(`${options.emulateUrl}/_ai/rules`);
      if (!res.ok) {
        checks.push({
          name: "emulate-ready",
          ok: false,
          detail: `GET /_ai/rules failed: HTTP ${res.status}`,
        });
      } else {
        const body = (await res.json()) as {
          strict?: boolean;
          rules?: Array<{ id?: string }>;
        };
        const loadedIds = new Set((body.rules ?? []).map((r) => r.id).filter(Boolean));
        const missing = (options.expectedRuleIds ?? []).filter((id) => !loadedIds.has(id));
        const ok = body.strict === true && missing.length === 0;
        checks.push({
          name: "emulate-ready",
          ok,
          detail: ok
            ? `emulate strict=${body.strict}, ${loadedIds.size} rules loaded`
            : `strict=${String(body.strict)}, missing rules: ${missing.join(", ")}`,
        });
      }
    } catch (error) {
      checks.push({
        name: "emulate-ready",
        ok: false,
        detail: `emulate unreachable: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  } else if (options.mode === "live" && options.passThroughUrls) {
    for (const [name, url] of Object.entries(options.passThroughUrls)) {
      try {
        const res = await fetch(`${url}/health`);
        checks.push({
          name: `passthrough-${name}-ready`,
          ok: res.ok,
          detail: res.ok ? `Pass-through ${name} healthy at ${url}` : `HTTP ${res.status}`,
        });
      } catch (error) {
        checks.push({
          name: `passthrough-${name}-ready`,
          ok: false,
          detail: `Pass-through ${name} unreachable: ${error instanceof Error ? error.message : String(error)}`,
        });
      }
    }
  }

  // 3. Process environment points at receiver & emulate/passthrough
  const targetsReceiver = (url: string) => URL.canParse(url) && new URL(url).origin === options.receiverUrl;
  const destinations = [
    "SENTRY_DSN",
    "NEXT_PUBLIC_SENTRY_DSN",
    "SENTRY_LARAVEL_DSN",
    "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT",
  ].filter((name) => options.childEnv[name]);
  const mismatches = destinations.filter((name) => !targetsReceiver(options.childEnv[name]));
  const pointsToReceiver = destinations.length > 0 && mismatches.length === 0;
  checks.push({
    name: "env-dsn-points-to-receiver",
    ok: pointsToReceiver,
    detail: pointsToReceiver
      ? `SDK endpoints target ${options.receiverUrl}`
      : `Expected ${mismatches.join(", ") || "an SDK endpoint"} to target ${options.receiverUrl}`,
  });

  const expectedPrefix =
    options.mode === "emulated"
      ? options.emulateUrl
      : Object.values(options.passThroughUrls ?? {})[0];
  const upstreamEnvOk = options.upstreamEnvs.every((envName) => {
    const val = options.childEnv[envName];
    if (!val) return false;
    if (options.mode === "emulated" && options.emulateUrl) {
      return val.startsWith(options.emulateUrl);
    }
    return Object.values(options.passThroughUrls ?? {}).some((u) => val.startsWith(u));
  });
  checks.push({
    name: "env-upstream-points-to-harness",
    ok: upstreamEnvOk,
    detail: upstreamEnvOk
      ? `Upstream env vars (${options.upstreamEnvs.join(", ")}) point to ${expectedPrefix}`
      : `Upstream env mismatch: ${options.upstreamEnvs.map((e) => `${e}=${options.childEnv[e] ?? "(unset)"}`).join(", ")}`,
  });

  return {
    ok: checks.every((c) => c.ok),
    checks,
  };
}

export function formatDoctorReport(result: DoctorResult): string {
  return result.checks
    .map((c) => `  ${c.ok ? "OK" : "FAIL"}  ${c.name}: ${c.detail}`)
    .join("\n");
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const latest = args.includes("--latest");
  const cellArg = args.find((a) => !a.startsWith("--"));
  if (!cellArg) {
    console.error("Usage: doctor <cell> [--latest]");
    process.exit(1);
  }
  const cellDir = resolveCellDir(cellArg);
  const res = doctorInstall(cellDir, { latest });
  console.log(`doctor ${cellArg}: ${res.ok ? "PASS" : "FAIL"}`);
  console.log(formatDoctorReport(res));
  if (!res.ok) process.exit(1);
}
