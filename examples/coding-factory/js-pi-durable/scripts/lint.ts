import { spawnSync } from "node:child_process";
import { hash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

import { z } from "zod";

const baseline = "oxlint-baseline.txt";
const result = spawnSync("oxlint", ["--format=json"], {
  encoding: "utf-8",
  maxBuffer: 16 * 1024 * 1024,
  stdio: ["ignore", "pipe", "inherit"],
});
if (result.error) {
  throw result.error;
}
const report = z.object({
  diagnostics: z.array(
    z.object({
      filename: z.string(),
      code: z.string().optional(),
      message: z.string(),
      labels: z.array(
        z.object({ span: z.object({ line: z.number(), column: z.number() }) })
      ),
    })
  ),
  number_of_files: z.number().positive(),
});
const { diagnostics, number_of_files: files } = report.parse(
  JSON.parse(result.stdout)
);
if (result.status !== 0 && (result.status !== 1 || diagnostics.length === 0)) {
  throw new Error(`Oxlint failed (exit ${result.status})`);
}

// Match a finding once, even if the same line appears twice. Moving a line
// within its file is fine, but changing it requires fixing the finding.
const remaining = readFileSync(baseline, "utf-8").split("\n").filter(Boolean);
const sources = new Map<string, string[]>();
const kept: string[] = [];
for (const { filename, code, message, labels } of diagnostics) {
  const location = labels[0]?.span;
  if (code !== undefined && location) {
    const lines =
      sources.get(filename) ?? readFileSync(filename, "utf-8").split("\n");
    sources.set(filename, lines);
    const line = lines[location.line - 1]?.trim();
    const id = hash("sha256", `${message}\n${line}`).slice(0, 16);
    const key = `${filename} ${code} ${id}`;
    const match = remaining.indexOf(key);
    if (match !== -1) {
      remaining.splice(match, 1);
      kept.push(key);
      continue;
    }
  }
  console.error(
    `${filename}:${location?.line ?? 1}:${location?.column ?? 1} ${code ?? "error"} ${message}`
  );
  process.exitCode = 1;
}

if (remaining.length > 0 && process.exitCode !== 1) {
  if (process.argv.includes("--prune")) {
    writeFileSync(
      baseline,
      kept
        .toSorted()
        .map((key) => `${key}\n`)
        .join("")
    );
  } else {
    console.error(
      `Run pnpm lint:prune to remove fixed findings (${remaining.length}).`
    );
    process.exitCode = 1;
  }
}
console.log(
  `Oxlint checked ${files} files, ${diagnostics.length - kept.length} new findings, ${kept.length} existing.`
);
