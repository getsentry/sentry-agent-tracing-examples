import fs from "node:fs";
import path from "node:path";
import type { ConventionsSnapshot } from "./sync.ts";
import { checkerRootDir } from "./sync.ts";

let cachedSnapshot: ConventionsSnapshot | undefined;

export function loadConventions(rootDir = checkerRootDir()): ConventionsSnapshot {
  if (cachedSnapshot && rootDir === checkerRootDir()) {
    return cachedSnapshot;
  }

  const pkgPath = path.join(rootDir, "package.json");
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as {
    sentryConventions?: { repo?: string; commit?: string };
  };
  const expectedCommit = pkg.sentryConventions?.commit;
  if (!expectedCommit) {
    throw new Error(`Missing sentryConventions.commit in ${pkgPath}`);
  }

  const snapshotPath = path.join(rootDir, "conventions", "sentry-conventions.json");
  if (!fs.existsSync(snapshotPath)) {
    throw new Error(
      `Missing ${snapshotPath}. Run "pnpm --dir tools/checker conventions sync" to generate it.`,
    );
  }

  const snapshot = JSON.parse(fs.readFileSync(snapshotPath, "utf8")) as ConventionsSnapshot;
  if (snapshot.commit !== expectedCommit) {
    throw new Error(
      `sentry-conventions snapshot commit mismatch: snapshot has ${snapshot.commit}, package.json pins ${expectedCommit}. Run "pnpm --dir tools/checker conventions sync".`,
    );
  }

  if (rootDir === checkerRootDir()) {
    cachedSnapshot = snapshot;
  }
  return snapshot;
}
