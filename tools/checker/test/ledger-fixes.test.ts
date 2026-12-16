import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import YAML from "yaml";
import { runLedgerLint } from "../src/ledger/lint.ts";
import { parseManualMarkers } from "../src/ledger/markers.ts";
import { scanFileSentryPatterns } from "../src/ledger/patterns.ts";
import { checkProbe } from "../src/ledger/retest.ts";
import { buildUpstreamReport, formatUpstreamReport, runLedgerWatch } from "../src/ledger/watch.ts";
import { loadJsSpanV2Fixture } from "./fixture-loader.ts";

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

function writeDemoRepo(tmpRepo: string): string {
  const cellDir = path.join(tmpRepo, "examples", "chat", "demo");
  fs.mkdirSync(cellDir, { recursive: true });
  fs.writeFileSync(
    path.join(cellDir, "example.yaml"),
    [
      "row: chat",
      "evidence: turn",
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
    ["export class Tracker {", "  #client = Sentry.getClient(); // sentry-manual: pr-merged", "}"].join("\n") + "\n",
    "utf8",
  );
  const entry = (id: string, status: string, tracking?: string) => ({
    id,
    what: id,
    why: "test",
    class: "sdk",
    owner: "sentry-javascript",
    ...(tracking ? { tracking } : {}),
    status,
    checks: ["agents-named"],
    since: "2026-12-07",
  });
  fs.writeFileSync(
    path.join(cellDir, "sentry-manual.yaml"),
    YAML.stringify([
      entry("pr-merged", "worked-around", "https://github.com/getsentry/sentry-javascript/pull/101"),
      entry("visible-gap", "visible", "https://github.com/getsentry/sentry-javascript/pull/102"),
      entry("wip-todo-gap", "todo"),
    ]),
    "utf8",
  );
  return cellDir;
}

test("ledger lint accepts the demo cell, warns on todo entries, and fails on an unknown marker", () => {
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "checker-lint-test-"));
  try {
    const cellDir = writeDemoRepo(tmpRepo);
    const patches = path.join(tmpRepo, "tools/checker/ledger/without/chat/demo");
    fs.mkdirSync(patches, { recursive: true });
    fs.writeFileSync(path.join(patches, "pr-merged.patch"), [
      "--- a/app.ts", "+++ b/app.ts", "@@ -1,3 +1,2 @@", " export class Tracker {",
      "-  #client = Sentry.getClient(); // sentry-manual: pr-merged", " }", "",
    ].join("\n"));
    const lint = runLedgerLint({ repoRoot: tmpRepo });
    assert.equal(lint.ok, true);
    assert.equal(lint.results[0].warnings.some((w) => w.includes("wip-todo-gap")), true);

    const app = path.join(cellDir, "app.ts");
    fs.writeFileSync(app, fs.readFileSync(app, "utf8").replace("Tracker", "RenamedTracker"));
    assert.ok(runLedgerLint({ repoRoot: tmpRepo }).results[0].errors.some(e => e.includes("pr-merged.patch")));

    fs.appendFileSync(path.join(cellDir, "app.ts"), "// sentry-manual: unknown-empty\n", "utf8");
    const badMarkerLint = runLedgerLint({ repoRoot: tmpRepo });
    assert.equal(badMarkerLint.ok, false);
    assert.equal(badMarkerLint.results[0].errors.some((e) => e.includes("unknown-empty")), true);
  } finally {
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
});

test("upstream watch reports each fix once by release ancestry, gives retest steps, and never edits ledgers", async () => {
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "checker-watch-test-"));
  try {
    const cellDir = writeDemoRepo(tmpRepo);
    fs.mkdirSync(path.join(tmpRepo, "tools", "checker", "ledger"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpRepo, "tools", "checker", "ledger", "upstream.yaml"),
      YAML.stringify([
        { tracking: "https://github.com/getsentry/sentry-javascript/pull/101", what: "same fix", retest: "Run the upstream test at {tag}." },
        { tracking: "https://github.com/getsentry/sentry-javascript/pull/103", what: "replacement", retest: "n/a",
          replaces: "https://github.com/getsentry/sentry-javascript/pull/99",
          probe: { cell: "chat/demo", scenario: "one", check: "function-id" } },
        { tracking: "https://github.com/getsentry/sentry-python/issues/202", what: "unreadable", retest: "n/a" },
      ]),
      "utf8",
    );
    const ledgerBefore = fs.readFileSync(path.join(cellDir, "sentry-manual.yaml"), "utf8");
    const js = "repos/getsentry/sentry-javascript";
    const responses: Record<string, unknown> = {
      [`${js}/pulls/101`]: { title: "Fix A", state: "closed", merged: true, merge_commit_sha: "m101", head: { sha: "h101" } },
      [`${js}/pulls/102`]: { title: "Fix B", state: "closed", merged: true, merge_commit_sha: "m102", head: { sha: "h102" } },
      [`${js}/pulls/103`]: { title: "Fix C", state: "open", draft: true, merged: false, merge_commit_sha: null, head: { sha: "h103" } },
      [`${js}/releases?per_page=50`]: [
        { tag_name: "9.47.0", draft: false, prerelease: false },
        { tag_name: "10.5.0-beta.1", draft: false, prerelease: true },
        { tag_name: "10.4.0", draft: false, prerelease: false },
      ],
      [`${js}/compare/m101...10.4.0?per_page=1`]: { status: "ahead" },
      [`${js}/compare/m102...10.4.0?per_page=1`]: { status: "behind" },
    };
    const github = async (apiPath: string) => {
      if (!(apiPath in responses)) throw new Error(`fetch failed for ${apiPath}`);
      return responses[apiPath];
    };

    const report = await buildUpstreamReport({ repoRoot: tmpRepo, github });
    const byNumber = new Map(report.fixes.map((f) => [f.ref.number, f]));
    assert.deepEqual([...byNumber.keys()].sort(), ["101", "102", "103", "202"]);

    const released = byNumber.get("101");
    assert.equal(released?.state, "released-needs-verification");
    assert.equal(released?.latestStable, "10.4.0");
    assert.match(released?.retest?.[0] ?? "", /pnpm --dir examples\/chat\/demo add @sentry\/nextjs@10\.4\.0/);
    assert.match(released?.retest?.[0] ?? "", /sentry-manual: pr-merged/);
    assert.equal(released?.retest?.[1], "Run the upstream test at 10.4.0.");

    assert.equal(byNumber.get("102")?.state, "merged-awaiting-release");
    assert.equal(byNumber.get("102")?.retest, undefined);
    assert.equal(byNumber.get("103")?.state, "open");
    const rendered = formatUpstreamReport(report);
    assert.ok(rendered.includes("| draft | replacement ([replaces closed PR](https://github.com/getsentry/sentry-javascript/pull/99))"));
    assert.equal(byNumber.get("202")?.state, "lookup-failed");
    assert.equal(report.failures.length, 1);

    await assert.rejects(runLedgerWatch({ repoRoot: tmpRepo, github }), /could not verify 1 item/);
    assert.equal(fs.readFileSync(path.join(cellDir, "sentry-manual.yaml"), "utf8"), ledgerBefore);
  } finally {
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
});

test("Cloudflare setup allows the two wrappers but still flags custom Sentry calls", () => {
  const hits = scanFileSentryPatterns({
    column: "js", framework: "pi-durable", sdk: "@sentry/cloudflare",
    relPath: "worker.ts", isBaselineFile: true,
    content: [
      "export default Sentry.withSentry<Env>(options, handler);",
      "const Worker = Sentry.instrumentDurableObjectWithSentry(options, Durable);",
      "Sentry.withSentry(() => Sentry.getClient(), handler);",
      "Sentry.captureException(err);",
    ].join("\n"),
  });
  assert.deepEqual(hits.map(hit => hit.line), [3, 4]);
});

test("Python's logs switch is basic setup, but other options on the same line are not", () => {
  const hits = (content: string) =>
    scanFileSentryPatterns({ column: "python", framework: "x", relPath: "instrument.py", content, isBaselineFile: true });
  assert.deepEqual(hits('sentry_sdk.init(dsn="x", integrations=[LoggingIntegration()])'), []);
  assert.equal(hits('sentry_sdk.init(dsn="x", integrations=[LoggingIntegration()], before_send=f)').length, 1);
  assert.equal(hits("    before_send_log=f,").length, 1);
});

test("release probes catch missing child IDs and repeated instructions even on a passing conversation", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "checker-probes-"));
  try {
    const { capture, calls, manifest } = loadJsSpanV2Fixture("two-turns");
    const writeCapture = () => fs.writeFileSync(path.join(dir, "capture.ndjson"), JSON.stringify(capture));
    writeCapture();
    assert.equal(checkProbe(dir, "function-id", manifest), false);
    for (const span of capture.spans) span.data["gen_ai.function_id"] = manifest.agents[0];
    writeCapture();
    assert.equal(checkProbe(dir, "function-id", manifest), true);

    const requests = calls.map(call => {
      const messages = call.jsonBody?.messages as Array<{ role: string; content: Array<{ text: string }> }>;
      const system = messages.find(m => m.role === "system")!.content[0].text;
      return { jsonBody: { messages: [{ role: "system", content: system }] } };
    });
    fs.writeFileSync(path.join(dir, "calls.json"), JSON.stringify(requests));
    assert.equal(checkProbe(dir, "current-instructions", manifest), true);
    const model = capture.spans.filter(s => s.op === "gen_ai.generate_content").at(-1)!;
    const instructions = JSON.parse(String(model.data["gen_ai.system_instructions"]));
    model.data["gen_ai.system_instructions"] = JSON.stringify([...instructions, ...instructions]);
    writeCapture();
    assert.equal(checkProbe(dir, "current-instructions", manifest), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
