import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import YAML from "yaml";
import { runLedgerLint } from "../src/ledger/lint.ts";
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

  // JS private fields with trailing markers are code lines, not # comments; zero-line standalone markers retain IDs.
  const jsPrivateCode = [
    "class Client {",
    "  #client = Sentry.getClient(); // sentry-manual: private-field",
    "}",
    "// sentry-manual: dangling-unknown",
    "// sentry-manual-end",
  ].join("\n");
  const jsPrivateMarkers = parseManualMarkers(jsPrivateCode, { column: "js" });
  assert.deepEqual(jsPrivateMarkers.idToCodeLines.get("private-field"), [2]);
  assert.equal(jsPrivateMarkers.lineToIds.get(2)?.has("private-field"), true);
  assert.equal(
    jsPrivateMarkers.markerOccurrences.some((m) => m.id === "dangling-unknown" && m.line === 4),
    true,
  );

  // Python baseline scan catches non-baseline options on the same line as valid traces_sample_rate=1.0.
  const pySameLineHits = scanFileSentryPatterns({
    column: "python",
    framework: "pydantic-ai",
    relPath: "sentry_init.py",
    content: "  sentry_sdk.init(dsn=dsn, traces_sample_rate=1.0, integrations=[TypeSafeIntegration()])\n",
    isBaselineFile: true,
  });
  assert.equal(pySameLineHits.length, 1);
  assert.match(pySameLineHits[0].pattern, /non-baseline sentry_sdk\.init option/);

  // Laravel .env.example strips inline comments before validating SENTRY_TRACES_SAMPLE_RATE.
  const envCommentHits = scanFileSentryPatterns({
    column: "laravel",
    framework: "laravel-ai",
    relPath: ".env.example",
    content: "SENTRY_TRACES_SAMPLE_RATE=1.0 # full capture\n",
    isBaselineFile: true,
  });
  assert.deepEqual(envCommentHits, []);

  // Prefix block comment before code with trailing marker still covers that line; JSX block marker covers following code.
  const inlinePrefixMarkers = parseManualMarkers(
    "/* eslint-disable */ Sentry.captureException(err); // sentry-manual: inline-prefix\n",
    { column: "js" },
  );
  assert.equal(inlinePrefixMarkers.lineToIds.get(1)?.has("inline-prefix"), true);
  assert.deepEqual(inlinePrefixMarkers.idToCodeLines.get("inline-prefix"), [1]);

  const jsxBlockMarkers = parseManualMarkers(
    "{/* sentry-manual: jsx-block */}\n<div>{Sentry.foo()}</div>\n",
    { column: "js" },
  );
  assert.equal(jsxBlockMarkers.nonCodeLines.has(1), true);
  assert.deepEqual(jsxBlockMarkers.idToCodeLines.get("jsx-block"), [2]);

  // Baseline JS file ignores Sentry.init( inside trailing // comments.
  const commentedInitHits = scanFileSentryPatterns({
    column: "js",
    framework: "ai-sdk",
    relPath: "sentry.server.config.ts",
    content: 'setup(); // Sentry.init({ environment: "prod" })\n',
    isBaselineFile: true,
  });
  assert.deepEqual(commentedInitHits, []);

  // Non-baseline Python file ignores sentry_sdk inside trailing # comments.
  const pyCommentHits = scanFileSentryPatterns({
    column: "python",
    framework: "pydantic-ai",
    relPath: "helpers.py",
    content: 'print("ok")  # see sentry_sdk docs\n',
    isBaselineFile: false,
  });
  assert.deepEqual(pyCommentHits, []);

  // Assigned multiline Python strings do not desync block state and hide subsequent sentry_sdk calls.
  const pyMultilineHits = scanFileSentryPatterns({
    column: "python",
    framework: "pydantic-ai",
    relPath: "helpers.py",
    content: 'query = """\nSELECT 1\n"""\nsentry_sdk.capture_message("leak")\n',
    isBaselineFile: false,
  });
  assert.equal(pyMultilineHits.length, 1);
  assert.equal(pyMultilineHits[0].line, 4);
  assert.equal(pyMultilineHits[0].pattern, "sentry_sdk");

  // Baseline Python and PHP files flag non-init SDK calls while keeping init clean.
  const pyBaselineNonInitHits = scanFileSentryPatterns({
    column: "python",
    framework: "pydantic-ai",
    relPath: "app.py",
    content: [
      "import sentry_sdk",
      "sentry_sdk.init(dsn=dsn, traces_sample_rate=1.0)",
      'sentry_sdk.start_span(op="gen_ai.chat")',
    ].join("\n"),
    isBaselineFile: true,
  });
  assert.equal(pyBaselineNonInitHits.length, 1);
  assert.equal(pyBaselineNonInitHits[0].line, 3);
  assert.equal(pyBaselineNonInitHits[0].pattern, "sentry_sdk outside baseline init");

  const phpBaselineNonInitHits = scanFileSentryPatterns({
    column: "php",
    framework: "openai-php",
    relPath: "index.php",
    content: [
      "<?php",
      "\\Sentry\\init(['traces_sample_rate' => 1.0]);",
      "\\Sentry\\captureMessage('leak');",
    ].join("\n"),
    isBaselineFile: true,
  });
  assert.equal(phpBaselineNonInitHits.length, 1);
  assert.equal(phpBaselineNonInitHits[0].line, 3);
  assert.equal(phpBaselineNonInitHits[0].pattern, "Sentry PHP call outside baseline init");
});

test("runLedgerWatch updates worked-around entries cleanly for ledger lint, skips visible entries, and fails on lookup errors", () => {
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
        "expected-failures:",
        "  - check: agents-named",
        "    ledger: visible-gap",
        "scenarios:",
        "  one:",
        '    run: "true"',
        "    turns: 1",
      ].join("\n") + "\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(cellDir, "app.ts"),
      [
        "export class Tracker {",
        "  #client = Sentry.getClient(); // sentry-manual: pr-unmerged",
        "  run() { Sentry.setTag('a', 'b'); } // sentry-manual: pr-merged",
        "}",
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
          status: "worked-around",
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
          status: "worked-around",
          checks: ["agents-named"],
          since: "2026-12-07",
        },
        {
          id: "visible-gap",
          what: "visible gap stays visible",
          why: "test",
          class: "sdk",
          owner: "sentry-javascript",
          tracking: "https://github.com/getsentry/sentry-javascript/issues/102",
          status: "visible",
          checks: ["agents-named"],
          since: "2026-12-07",
        },
        {
          id: "wip-todo-gap",
          what: "in-progress todo entry without markers",
          why: "test",
          class: "sdk",
          owner: "sentry-javascript",
          status: "todo",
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
    const afterLint = runLedgerLint({ repoRoot: tmpRepo });
    assert.equal(afterLint.ok, true);
    assert.equal(
      afterLint.results[0].warnings.some((w) => w.includes("wip-todo-gap")),
      true,
    );

    // Standalone marker with zero covered lines naming an unknown id must fail lint Rule 2.
    fs.appendFileSync(path.join(cellDir, "app.ts"), "// sentry-manual: unknown-empty\n", "utf8");
    const badMarkerLint = runLedgerLint({ repoRoot: tmpRepo });
    assert.equal(badMarkerLint.ok, false);
    assert.equal(
      badMarkerLint.results[0].errors.some((e) => e.includes("unknown-empty")),
      true,
    );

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
          status: "worked-around",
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

test("Python's logs switch is basic setup, but other options on the same line are not", () => {
  const hits = (content: string) =>
    scanFileSentryPatterns({ column: "python", framework: "x", relPath: "instrument.py", content, isBaselineFile: true });
  assert.deepEqual(hits('sentry_sdk.init(dsn="x", integrations=[LoggingIntegration()])'), []);
  assert.equal(hits('sentry_sdk.init(dsn="x", integrations=[LoggingIntegration()], before_send=f)').length, 1);
  assert.equal(hits("    before_send_log=f,").length, 1);
});
