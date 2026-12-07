import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import YAML from "yaml";
import { parseManualMarkers } from "../src/ledger/markers.ts";
import { scanFileSentryPatterns } from "../src/ledger/patterns.ts";
import { runLedgerWatch } from "../src/ledger/watch.ts";

test("ledger marker and pattern scanners handle block comments, inner trailing markers, multiline withSentryConfig, and Laravel env rates", () => {
  const markedCode = [
    "// sentry-manual: outer-gap",
    "const a = 1;",
    "",
    "const b = traceLog(); // sentry-manual: inner-trailing",
    "// sentry-manual-end",
  ].join("\n");
  const markers = parseManualMarkers(markedCode);
  assert.deepEqual(markers.idToCodeLines.get("outer-gap"), [2, 4]);
  assert.deepEqual(markers.idToCodeLines.get("inner-trailing"), [4]);

  const inlineAfterBlockHits = scanFileSentryPatterns({
    column: "js",
    framework: "ai-sdk",
    relPath: "app/route.ts",
    content: "/* eslint-disable */ Sentry.captureException(err);\n",
    isBaselineFile: false,
  });
  assert.equal(inlineAfterBlockHits.length, 1);
  assert.equal(inlineAfterBlockHits[0].line, 1);

  const blockInInitHits = scanFileSentryPatterns({
    column: "js",
    framework: "ai-sdk",
    relPath: "sentry.server.config.ts",
    content: [
      'import * as Sentry from "@sentry/nextjs";',
      "Sentry.init({",
      '  dsn: "https://example@ingest.sentry.io/1",',
      "  /*",
      "    }",
      '    environment: "commented-out",',
      "  */",
      "  tracesSampleRate: 0.25,",
      "});",
    ].join("\n"),
    isBaselineFile: true,
  });
  assert.equal(blockInInitHits.length, 1);
  assert.match(blockInInitHits[0].pattern, /tracesSampleRate/);
  assert.equal(blockInInitHits[0].line, 8);

  const multilineNextConfigHits = scanFileSentryPatterns({
    column: "js",
    framework: "ai-sdk",
    relPath: "next.config.ts",
    content: [
      'import { withSentryConfig } from "@sentry/nextjs/config";',
      "const nextConfig = {};",
      "export default withSentryConfig(",
      "  nextConfig,",
      "  {",
      "    silent: true,",
      "    tunnelRoute: true,",
      "  },",
      ");",
    ].join("\n"),
    isBaselineFile: true,
  });
  assert.equal(multilineNextConfigHits.length, 1);
  assert.match(multilineNextConfigHits[0].pattern, /tunnelRoute/);
  assert.equal(multilineNextConfigHits[0].line, 7);

  const laravelHits = scanFileSentryPatterns({
    column: "laravel",
    framework: "laravel-ai",
    relPath: "config/sentry.php",
    content: [
      "<?php",
      "return [",
      "  'dsn' => env('SENTRY_LARAVEL_DSN'),",
      "  'traces_sample_rate' => env('SENTRY_TRACES_SAMPLE_RATE', 1.0),",
      "];",
    ].join("\n"),
    isBaselineFile: true,
  });
  assert.deepEqual(laravelHits, []);
});

test("runLedgerWatch marks closed unmerged PRs declined, merged PRs fixed-upstream, and fails on lookup errors", () => {
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "checker-watch-test-"));
  try {
    const cellDir = path.join(tmpRepo, "examples", "chat", "demo");
    fs.mkdirSync(cellDir, { recursive: true });
    fs.writeFileSync(
      path.join(cellDir, "example.yaml"),
      [
        "row: chat",
        "column: js",
        "framework: ai-sdk",
        'sdk: "@sentry/nextjs"',
        "entry: http",
        "scenarios:",
        "  one:",
        '    run: "true"',
        "    turns: 1",
      ].join("\n") + "\n",
      "utf8",
    );
    const ledgerPath = path.join(cellDir, "sentry-manual.yaml");
    fs.writeFileSync(
      ledgerPath,
      YAML.stringify([
        {
          id: "pr-unmerged",
          what: "closed PR not merged",
          why: "test",
          class: "sdk",
          owner: "sentry-javascript",
          tracking: "https://github.com/getsentry/sentry-javascript/pull/100",
          status: "visible",
          checks: ["agents-named"],
          since: "2026-12-07",
        },
        {
          id: "pr-merged",
          what: "merged PR",
          why: "test",
          class: "sdk",
          owner: "sentry-javascript",
          tracking: "https://github.com/getsentry/sentry-javascript/pull/101",
          status: "visible",
          checks: ["agents-named"],
          since: "2026-12-07",
        },
      ]),
      "utf8",
    );

    const changes = runLedgerWatch({
      repoRoot: tmpRepo,
      queryItem: (ref) => ({
        ok: true,
        state: "closed",
        merged: ref.number === "101",
      }),
    });
    assert.equal(changes.length, 2);
    assert.equal(changes[0].newStatus, "declined");
    assert.equal(changes[1].newStatus, "fixed-upstream");

    fs.writeFileSync(
      ledgerPath,
      YAML.stringify([
        {
          id: "err-item",
          what: "lookup fails",
          why: "test",
          class: "sdk",
          owner: "sentry-javascript",
          tracking: "https://github.com/getsentry/sentry-javascript/issues/202",
          status: "visible",
          checks: ["agents-named"],
          since: "2026-12-07",
        },
      ]),
      "utf8",
    );
    assert.throws(
      () =>
        runLedgerWatch({
          repoRoot: tmpRepo,
          queryItem: () => ({ ok: false, error: "HTTP 500" }),
        }),
      /upstream-watch failed to check 1 tracking item/,
    );
  } finally {
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
});
