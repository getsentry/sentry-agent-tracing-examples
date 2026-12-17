import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { readFactory } from "../infra/definition.ts";
import manifest from "../package.json" with { type: "json" };

const root = path.resolve(import.meta.dirname, "..");

// Keep the issue client and signed webhooks. They are how the factory gets work.
const sources = [
  "src",
  "factory",
  "infra/definition.ts",
  ":!src/sentry",
  "extensions",
  "container",
  "scenarios/docker.ts",
  "scenarios/fixture",
  "scenarios/run.ts",
  "scenarios/worker.ts",
  "reference.ts",
  "factory.starter.ts",
  "emulate.yaml",
  "index.html",
  "public",
  "tsconfig.json",
  "vitest.config.ts",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  ".gitignore",
];

const withoutTracing = (source: string) =>
  source
    .replaceAll(/^[ \t]*\/\/ sentry-manual(?:: .*|-end)\n/gmu, "")
    .replaceAll(/^.*\bSENTRY_DSN\b.*\n/gmu, "")
    .replaceAll(
      /from "(?<prefix>\.\.?\/)sentry\/(?:worker|telemetry|conversation-id)\.ts"/gu,
      'from "$<prefix>telemetry.ts"'
    );

const stripSentry = (destination: string) => {
  // Refuse an existing directory. Stale packages or SDK files would invalidate the eval.
  mkdirSync(destination);
  const write = (name: string, content: string | Buffer) => {
    const file = path.join(destination, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
  };
  const files = execFileSync("git", ["ls-files", "-z", "--", ...sources], {
    cwd: root,
    encoding: "utf-8",
  });
  for (const name of files.split("\0").filter(Boolean)) {
    const data = readFileSync(path.join(root, name));
    write(
      name,
      name.endsWith(".ts") ? withoutTracing(data.toString("utf-8")) : data
    );
  }
  write(
    "src/telemetry.ts",
    readFileSync(path.join(root, "scripts/uninstrumented.ts"), "utf-8")
  );
  // Standalone evaluation tools can bundle without the Factory Vite configuration.
  write(
    "src/agents/program.ts",
    `import type {Program} from "../../infra/definition.ts";\ndeclare const __FACTORY_PROGRAM__:Program;\nexport const program:Program = typeof __FACTORY_PROGRAM__ === "undefined" ? ${JSON.stringify(readFactory("factory").program)} : __FACTORY_PROGRAM__;\n`
  );
  // Evaluations never copy the operator's deployment settings.
  write("factory.config.ts", 'export { default } from "./reference.ts";\n');
  const dependencies = Object.fromEntries(
    Object.entries(manifest.dependencies).filter(
      ([key]) => !key.startsWith("@sentry/")
    )
  );
  const { build, typecheck, scenario, test } = manifest.scripts;
  const dev = manifest.devDependencies;
  const pkg = {
    ...manifest,
    name: "coding-factory",
    scripts: { build, typecheck, scenario, test },
    dependencies,
    devDependencies: {
      "@cloudflare/workers-types": dev["@cloudflare/workers-types"],
      "@types/node": dev["@types/node"],
      esbuild: dev.esbuild,
      "fast-check": dev["fast-check"],
      miniflare: dev.miniflare,
      typescript: dev.typescript,
      vite: dev.vite,
      vitest: dev.vitest,
      yaml: dev.yaml,
    },
  };
  write("package.json", `${JSON.stringify(pkg, null, 2)}\n`);
  // Prune the original lockfile using the package manager that created it.
  execFileSync(
    "pnpm",
    [
      "install",
      "--lockfile-only",
      "--prefer-offline",
      "--no-frozen-lockfile",
      "--ignore-scripts",
    ],
    {
      cwd: destination,
      stdio: "inherit",
    }
  );
  assert.ok(
    !readFileSync(path.join(destination, "pnpm-lock.yaml"), "utf-8").includes(
      "@sentry/"
    ),
    "The fixture still depends on a Sentry package"
  );
};

const [destination] = process.argv.slice(2);
assert.ok(
  destination !== undefined && destination.trim() !== "",
  "Provide a new directory for the fixture"
);
stripSentry(path.resolve(destination));
