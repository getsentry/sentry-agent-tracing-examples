import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { text } from "node:stream/consumers";
import test from "node:test";
import { gzipSync } from "node:zlib";
import YAML from "yaml";
import { doctorInstall } from "../src/doctor.ts";
import { EmulateHarness } from "../src/emulate/server.ts";
import { evaluateScenario } from "../src/evaluator/index.ts";
import { evaluateRequestRules } from "../src/evaluator/request-rules.ts";
import type { ScenarioEvaluation } from "../src/evaluator/types.ts";
import { runLedgerLint } from "../src/ledger/lint.ts";
import { scanFileSentryPatterns } from "../src/ledger/patterns.ts";
import { runLedgerReport } from "../src/ledger/report.ts";
import { repoRootDir } from "../src/manifest.ts";
import { LivePassThrough, SpendBudget } from "../src/proxy/live-passthrough.ts";
import { LocalReceiver } from "../src/receiver/server.ts";
import type { RecordedHttpCall } from "../src/receiver/types.ts";
import { checkCell, isModelInferenceCall, readExtraRecordedCalls, verifyServerScrubbingReadback } from "../src/runner.ts";
import { loadJsSpanV2Fixture } from "./fixture-loader.ts";

test("end-to-end checkCell runs examples/chat/js-ai-sdk in isolated runsDir and writes results.json", async (t) => {
  const root = repoRootDir();
  const tmpRuns = fs.mkdtempSync(path.join(os.tmpdir(), "checker-e2e-runs-"));
  t.after(() => {
    fs.rmSync(tmpRuns, { recursive: true, force: true });
  });

  const summary = await checkCell("examples/chat/js-ai-sdk", {
    mode: "emulated",
    repoRoot: root,
    runsDir: tmpRuns,
  });

  assert.equal(summary.passed, true);
  assert.equal(summary.cell, "chat/js-ai-sdk");
  assert.equal(summary.mode, "emulated");
  assert.equal(summary.blocked, false);
  assert.equal(summary.scenarios.length, 6);

  const cellRunsDir = path.join(tmpRuns, "examples", "chat", "js-ai-sdk");
  const summaryFile = JSON.parse(fs.readFileSync(path.join(cellRunsDir, "summary.json"), "utf8")) as {
    passed: boolean;
    fullRun?: boolean;
    scenarios: ScenarioEvaluation[];
  };
  assert.equal(summaryFile.passed, true);
  assert.equal(summaryFile.fullRun, true);

  for (const scenarioName of ["two-turns", "tool-failure", "provider-error", "provider-error-zdr", "zdr-tenant", "regular-tenant"]) {
    const resPath = path.join(cellRunsDir, scenarioName, "results.json");
    assert.equal(fs.existsSync(resPath), true, `Missing ${resPath}`);
    assert.equal(fs.existsSync(path.join(cellRunsDir, scenarioName, "extra-calls.json")), false);
    const saved = JSON.parse(fs.readFileSync(resPath, "utf8")) as ScenarioEvaluation;
    assert.equal(saved.passed, true);
    assert.equal(saved.didHappen, true);
    assert.equal(saved.strictModeMisses, 0);
    assert.deepEqual(saved.unexpectedFailures, []);
    assert.deepEqual(saved.inconclusiveChecks, []);

    const calls = JSON.parse(
      fs.readFileSync(path.join(cellRunsDir, scenarioName, "calls.json"), "utf8"),
    ) as RecordedHttpCall[];
    for (const c of calls) {
      if (c.headers.authorization !== undefined) {
        assert.equal(c.headers.authorization, "[REDACTED]");
      }
    }

    const byId = new Map(saved.checks.map((c) => [c.id, c]));
    assert.equal(byId.get("request-no-openrouter-cache")?.status, "pass");
    assert.equal(byId.get("request-openrouter-data-collection-deny")?.status, "pass");
    assert.equal(byId.get("turn-is-one-trace")?.status, "pass");

    assert.equal(byId.get("agents-named")?.hosted, undefined);
    assert.deepEqual(byId.get("agents-named")?.app, ["function-id"]);
    if (scenarioName === "tool-failure") {
      assert.equal(byId.get("errors-in-turn-trace")?.status, "pass");
    }
    if (scenarioName === "provider-error") {
      assert.equal(byId.get("provider-error-is-issue")?.status, "pass");
      assert.deepEqual(byId.get("provider-error-is-issue")?.workarounds, ["streamtext-on-error"]);
      assert.equal(byId.get("errors-in-turn-trace")?.status, "pass");
    }
    if (scenarioName === "zdr-tenant") {
      assert.equal(byId.get("content-off-keeps-spans")?.status, "pass");
      assert.equal(byId.get("seeded-values-absent")?.status, "pass");
    }
    if (scenarioName === "regular-tenant") {
      assert.equal(byId.get("content-on-elsewhere")?.status, "pass");
    }
  }
});

test("EmulateHarness serves embeddings emulator, redacts recorded credentials, and flags strict misses", async (t) => {
  const harness = new EmulateHarness({ services: ["github"] });
  await harness.start();
  t.after(async () => {
    await harness.close();
  });

  await harness.loadScenarioRules({ rules: [] });

  const embedRes = await fetch(`${harness.modelBaseUrl}/v1/embeddings`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer sk-emulate-secret",
    },
    body: JSON.stringify({
      model: "openai/text-embedding-3-small",
      input: ["acme hoodie", "coffee mug"],
      dimensions: 64,
    }),
  });
  assert.equal(embedRes.status, 200);
  const embedJson = (await embedRes.json()) as {
    object: string;
    data: Array<{ embedding: number[]; index: number }>;
    usage: { prompt_tokens: number; total_tokens: number };
  };
  assert.equal(embedJson.object, "list");
  assert.equal(embedJson.data.length, 2);
  assert.equal(embedJson.data[0].embedding.length, 64);
  assert.ok(embedJson.usage.prompt_tokens > 0);

  const unmatchedRes = await fetch(`${harness.modelBaseUrl}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "anthropic/claude-sonnet-5",
      messages: [{ role: "user", content: "unmatched prompt" }],
    }),
  });
  assert.notEqual(unmatchedRes.status, 200);

  assert.ok(harness.githubBaseUrl);
  const ghRes = await fetch(`${harness.githubBaseUrl}/repos/acme/app/pulls`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer gh-secret",
      "x-openrouter-cache": "true",
    },
    body: JSON.stringify({ title: "Fix ticket", head: "fix/branch", base: "main" }),
  });
  assert.ok(ghRes.status < 500);

  const recorded = harness.getRecordedCalls();
  assert.equal(recorded.length, 3);
  assert.equal(recorded[0].path, "/v1/embeddings");
  assert.equal(recorded[0].strictMiss, false);
  assert.equal(recorded[0].headers.authorization, "[REDACTED]");
  assert.equal(recorded[1].strictMiss, true);
  assert.equal(recorded[2].upstream, "github");
  assert.equal(recorded[2].headers.authorization, "[REDACTED]");
  const requestRules = evaluateRequestRules(recorded, {
    openrouter: { env: "MODEL_BASE_URL", url: "https://openrouter.ai/api/v1" },
  });
  assert.equal(requestRules.find((r) => r.id === "request-no-openrouter-cache")?.status, "pass");

  // Extra recorded calls file merges external emulator writes and redacts credentials.
  const tmpExtraDir = fs.mkdtempSync(path.join(os.tmpdir(), "checker-extra-calls-"));
  t.after(() => fs.rmSync(tmpExtraDir, { recursive: true, force: true }));
  const extraFile = path.join(tmpExtraDir, "extra-calls.json");
  fs.writeFileSync(
    extraFile,
    JSON.stringify([
      {
        upstream: "sentry",
        method: "POST",
        path: "/api/0/issues/1/comments/",
        targetUrl: "http://127.0.0.1:4100/api/0/issues/1/comments/?token=secret123",
        headers: { authorization: "Bearer sntrys_secret" },
        rawBody: '{"text":"done"}',
        status: 201,
      },
    ]),
  );
  const extraCalls = readExtraRecordedCalls(extraFile);
  assert.equal(extraCalls.length, 1);
  assert.equal(extraCalls[0].upstream, "sentry");
  assert.equal(extraCalls[0].headers.authorization, "[REDACTED]");
  assert.equal(extraCalls[0].targetUrl.includes("secret123"), false);
});

test("LivePassThrough redacts headers, shares SpendBudget, prices unknown models non-zero, and handles unreachable upstream", async (t) => {
  let receivedAuth: string | undefined;
  let receivedGoogKey: string | string[] | undefined;
  let receivedUrl: string | undefined;
  const stubServer = http.createServer((req, res) => {
    receivedAuth = req.headers.authorization;
    receivedGoogKey = req.headers["x-goog-api-key"];
    receivedUrl = req.url;
    if (req.url?.startsWith("/v1beta/models/gemini-3.6-flash:streamGenerateContent")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify([
          { candidates: [{ content: { parts: [{ text: "hello" }] } }] },
          { usageMetadata: { promptTokenCount: 40_000, candidatesTokenCount: 5_000 } },
        ]),
      );
      return;
    }
    if (req.url?.startsWith("/responses-sse")) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(
        `event: response.completed\ndata: ${JSON.stringify({
          type: "response.completed",
          response: {
            model: "openai/gpt-5.6-luna",
            usage: { input_tokens: 100, output_tokens: 50, cost: 0.25 },
          },
        })}\n\n`,
      );
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id: "chatcmpl-stub",
        choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 1_000_000, completion_tokens: 100_000 },
      }),
    );
  });
  await new Promise<void>((resolve) => {
    stubServer.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = stubServer.address();
  assert.ok(addr && typeof addr === "object");

  // Allocate and close an ephemeral port to deterministically trigger upstream ECONNREFUSED.
  const deadServer = http.createServer();
  await new Promise<void>((resolve) => deadServer.listen(0, "127.0.0.1", () => resolve()));
  const deadAddr = deadServer.address();
  assert.ok(deadAddr && typeof deadAddr === "object");
  const deadPort = deadAddr.port;
  await new Promise<void>((resolve) => deadServer.close(() => resolve()));

  const sharedBudget = new SpendBudget(2.0);
  const openRouterProxy = new LivePassThrough({
    upstreamName: "openrouter",
    targetBaseUrl: `http://127.0.0.1:${addr.port}`,
    budget: sharedBudget,
  });
  const gatewayProxy = new LivePassThrough({
    upstreamName: "gateway",
    targetBaseUrl: `http://127.0.0.1:${addr.port}`,
    budget: sharedBudget,
  });
  const deadProxy = new LivePassThrough({
    upstreamName: "unreachable",
    targetBaseUrl: `http://127.0.0.1:${deadPort}`,
    maxCostUsd: 1.0,
  });

  const sseBudget = new SpendBudget(5.0);
  const sseProxy = new LivePassThrough({
    upstreamName: "openrouter",
    targetBaseUrl: `http://127.0.0.1:${addr.port}`,
    budget: sseBudget,
  });

  await Promise.all([openRouterProxy.start(), gatewayProxy.start(), deadProxy.start(), sseProxy.start()]);
  t.after(async () => {
    await Promise.all([openRouterProxy.stop(), gatewayProxy.stop(), deadProxy.stop(), sseProxy.stop()]);
    await new Promise<void>((resolve) => stubServer.close(() => resolve()));
  });

  // Request 1 on openrouter uses openai/gpt-5.6-luna without reported cost -> non-zero fallback pricing exceeds $2.00 cap.
  const res1 = await fetch(`${openRouterProxy.baseUrl}/chat/completions?key=AIzaLiveQuerySecret`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer sk-real-live-token",
      "x-goog-api-key": "goog-live-secret",
      "x-openrouter-cache": "true",
    },
    body: JSON.stringify({
      model: "openai/gpt-5.6-luna",
      messages: [{ role: "user", content: "hi" }],
    }),
  });
  assert.equal(res1.status, 200);
  assert.equal(receivedAuth, "Bearer sk-real-live-token");
  assert.equal(receivedGoogKey, "goog-live-secret");
  assert.equal(receivedUrl, "/chat/completions?key=AIzaLiveQuerySecret");
  assert.ok(sharedBudget.spentUsd > 2.0);
  const recorded1 = openRouterProxy.getRecordedCalls()[0];
  assert.equal(recorded1.headers.authorization, "[REDACTED]");
  assert.equal(recorded1.headers["x-goog-api-key"], "[REDACTED]");
  assert.equal(recorded1.targetUrl.includes("AIzaLiveQuerySecret"), false);
  assert.equal(recorded1.targetUrl.includes("REDACTED"), true);

  // Responses SSE response.completed carries nested response.usage.cost -> advances SpendBudget.
  const sseRes = await fetch(`${sseProxy.baseUrl}/responses-sse`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "openai/gpt-5.6-luna", input: "hi" }),
  });
  assert.equal(sseRes.status, 200);
  await sseRes.text();
  assert.equal(sseBudget.spentUsd, 0.25);
  assert.equal(sseProxy.getRecordedCalls()[0].costUsd, 0.25);

  // Gemini JSON-array streamGenerateContent derives model pricing from URL when body omits modelVersion.
  const geminiRes = await fetch(
    `${sseProxy.baseUrl}/v1beta/models/gemini-3.6-flash:streamGenerateContent`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ contents: [{ parts: [{ text: "hi" }] }] }),
    },
  );
  assert.equal(geminiRes.status, 200);
  await geminiRes.text();
  const geminiCall = sseProxy.getRecordedCalls()[1];
  assert.equal(geminiCall.inputTokens, 40_000);
  assert.equal(geminiCall.outputTokens, 5_000);
  assert.equal(Number(geminiCall.costUsd.toFixed(6)), 0.009);
  assert.equal(Number(sseBudget.spentUsd.toFixed(6)), 0.259);

  // Inference call detection ignores GET /models & count_tokens while recognizing AI Gateway and Gemini endpoints.
  assert.equal(isModelInferenceCall({ ...recorded1, method: "GET", path: "/v1/models" }), false);
  assert.equal(isModelInferenceCall({ ...recorded1, method: "POST", path: "/v1/messages/count_tokens" }), false);
  assert.equal(isModelInferenceCall({ ...recorded1, method: "POST", path: "/v1/ai/language-model" }), true);
  assert.equal(isModelInferenceCall(recorded1), true);
  assert.equal(
    isModelInferenceCall({ ...recorded1, method: "POST", path: "/v1beta/models/gemini:generateContent" }),
    true,
  );

  // Request 2 on SECOND upstream (gateway) must be blocked by shared SpendBudget.
  const res2 = await fetch(`${gatewayProxy.baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "vendor/unlisted-model",
      messages: [{ role: "user", content: "second upstream" }],
    }),
  });
  assert.equal(res2.status, 402);
  assert.equal(sharedBudget.blocked, true);
  assert.equal(gatewayProxy.wasBlocked, true);

  // Unreachable upstream returns HTTP 502 cleanly instead of crashing the process.
  const resDead = await fetch(`${deadProxy.baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "openai/gpt-5.6-sol", messages: [] }),
  });
  assert.equal(resDead.status, 502);
  assert.equal(deadProxy.getRecordedCalls()[0].status, 502);

  const ruleResults = evaluateRequestRules(openRouterProxy.getRecordedCalls(), {
    openrouter: { env: "MODEL_BASE_URL", url: "https://openrouter.ai/api/v1" },
  });
  const byId = new Map(ruleResults.map((r) => [r.id, r]));
  assert.equal(byId.get("request-no-openrouter-cache")?.status, "fail");
  assert.equal(byId.get("request-openrouter-data-collection-deny")?.status, "fail");
});

test("LocalReceiver awaits forwarding and evaluateScenario fails on Sentry forwarding errors", async (t) => {
  let forwarded = "";
  const rejectServer = http.createServer(async (req, res) => {
    forwarded = await text(req);
    res.writeHead(403, { "content-type": "application/json" });
    res.end(JSON.stringify({ detail: "Invalid DSN project key" }));
  });
  await new Promise<void>((resolve) => rejectServer.listen(0, "127.0.0.1", () => resolve()));
  const rejectAddr = rejectServer.address();
  assert.ok(rejectAddr && typeof rejectAddr === "object");

  const receiver = new LocalReceiver({
    forwardDsn: `http://public@127.0.0.1:${rejectAddr.port}/999`,
  });
  await receiver.start();
  t.after(async () => {
    await receiver.stop();
    await new Promise<void>((resolve) => rejectServer.close(() => resolve()));
  });

  const fx = loadJsSpanV2Fixture("two-turns");
  const [envelope] = fx.capture.rawTexts;
  const { projectId, finish } = receiver.registerRun("fwd-fail");

  const postRes = await fetch(`${receiver.baseUrl}/api/${projectId}/envelope/`, {
    method: "POST",
    headers: { "content-type": "application/x-sentry-envelope", "content-encoding": "gzip" },
    body: new Uint8Array(gzipSync(envelope)),
  });
  assert.equal(postRes.status, 200);
  const capture = await finish();
  assert.deepEqual(capture.rawTexts, [envelope]);
  // Forwarding rewrites the envelope header for the destination project.
  assert.deepEqual(forwarded.split("\n").slice(1), envelope.split("\n").slice(1));
  assert.equal(capture.forwardingErrors.length, 1);

  const evalRes = evaluateScenario(
    {
      cell: "chat/js-ai-sdk",
      manifest: fx.manifest,
      scenarioName: "two-turns",
      mode: "emulated",
      capture: fx.capture,
      recordedCalls: fx.calls,
    },
    {
      didHappen: true,
      blocked: false,
      exitCode: 0,
      recordedModelCalls: fx.calls.length,
      strictModeMisses: 0,
      costUsd: 0,
    },
  );
  assert.equal(evalRes.passed, true);

  const evalWithFwdError = evaluateScenario(
    {
      cell: "chat/js-ai-sdk",
      manifest: fx.manifest,
      scenarioName: "two-turns",
      mode: "emulated",
      capture: {
        ...fx.capture,
        forwardingErrors: capture.forwardingErrors,
      },
      recordedCalls: fx.calls,
    },
    {
      didHappen: true,
      blocked: false,
      exitCode: 0,
      recordedModelCalls: fx.calls.length,
      strictModeMisses: 0,
      costUsd: 0,
    },
  );
  assert.equal(evalWithFwdError.passed, false);
  assert.equal(evalWithFwdError.unexpectedFailures.includes("sentry-forwarding-failed"), true);

  // Stalled forward target triggers forwarding timeout confirmation failure in waitForIdle.
  const hangSockets = new Set<import("node:net").Socket>();
  const hangServer = http.createServer((_req, _res) => {
    // Intentionally leave response open to simulate stalled upstream Sentry ingestion.
  });
  hangServer.on("connection", (socket) => {
    hangSockets.add(socket);
    socket.on("close", () => hangSockets.delete(socket));
  });
  await new Promise<void>((resolve) => hangServer.listen(0, "127.0.0.1", () => resolve()));
  const hangAddr = hangServer.address();
  assert.ok(hangAddr && typeof hangAddr === "object");

  const hangReceiver = new LocalReceiver({
    forwardDsn: `http://public@127.0.0.1:${hangAddr.port}/999`,
  });
  await hangReceiver.start();
  t.after(async () => {
    for (const s of hangSockets) s.destroy();
    await Promise.all([
      hangReceiver.stop(),
      new Promise<void>((resolve) => hangServer.close(() => resolve())),
    ]);
  });

  const { projectId: hangProj } = hangReceiver.registerRun("fwd-timeout");
  const hangRes = await fetch(`${hangReceiver.baseUrl}/api/${hangProj}/envelope/`, {
    method: "POST",
    headers: { "content-type": "application/x-sentry-envelope" },
    body: envelope,
  });
  assert.equal(hangRes.status, 200);
  await hangReceiver.waitForIdle(10, 20);
  const hangCapture = hangReceiver.getCapture("fwd-timeout");
  assert.equal(
    hangCapture.forwardingErrors.some((e) => e.includes("Timed out waiting for Sentry forwarding confirmation")),
    true,
  );
});

test("verifyServerScrubbingReadback validates trace-item attributes across all probe spans", async (t) => {
  const prevToken = process.env.SENTRY_AUTH_TOKEN;
  const prevOrg = process.env.SENTRY_ORG;
  process.env.SENTRY_AUTH_TOKEN = "test-sentry-token";
  process.env.SENTRY_ORG = "acme";
  t.after(() => {
    if (prevToken === undefined) delete process.env.SENTRY_AUTH_TOKEN;
    else process.env.SENTRY_AUTH_TOKEN = prevToken;
    if (prevOrg === undefined) delete process.env.SENTRY_ORG;
    else process.env.SENTRY_ORG = prevOrg;
  });

  const trace1 = "11111111111111111111111111111111";
  const trace2 = "22222222222222222222222222222222";
  const span1 = "aaaa1111aaaa1111";
  const span2 = "bbbb2222bbbb2222";
  const capture = {
    spans: [
      {
        trace_id: trace1,
        span_id: span1,
        op: "gen_ai.chat",
        data: { "gen_ai.operation.name": "chat", "gen_ai.input.messages": "Contact jane.doe@example.com" },
      },
      {
        trace_id: trace2,
        span_id: span2,
        op: "gen_ai.chat",
        data: { "gen_ai.operation.name": "chat", "gen_ai.input.messages": "Phone jane.doe@example.com" },
      },
    ],
  };

  let mode:
    | "empty-200"
    | "span-id-only"
    | "truncated-only"
    | "redaction-meta"
    | "missing-second-span"
    | "masked-all"
    | "leak-span2" = "empty-200";
  const requestedPaths: string[] = [];
  const server = http.createServer((req, res) => {
    const parsedUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    requestedPaths.push(`${parsedUrl.pathname}${parsedUrl.search}`);
    const reqTraceId = parsedUrl.searchParams.get("trace_id");
    const reqItemType = parsedUrl.searchParams.get("item_type");
    const isSpan1 = parsedUrl.pathname.endsWith(`/trace-items/${span1}/`) && reqTraceId === trace1 && reqItemType === "spans";
    const isSpan2 = parsedUrl.pathname.endsWith(`/trace-items/${span2}/`) && reqTraceId === trace2 && reqItemType === "spans";
    if (!isSpan1 && !isSpan2) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ detail: "Missing or invalid trace_id/item_type" }));
      return;
    }
    if (mode === "empty-200") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("");
      return;
    }
    const itemId = isSpan1 ? span1 : span2;
    if (mode === "span-id-only") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          itemId,
          timestamp: "2026-12-07T00:00:00Z",
          attributes: [],
          meta: {},
          links: [],
        }),
      );
      return;
    }
    if (mode === "truncated-only") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          itemId,
          timestamp: "2026-12-07T00:00:00Z",
          attributes: [{ name: "gen_ai.input.messages", type: "str", value: "Contact " }],
          meta: { "gen_ai.input.messages": { "": { len: 28, rem: [["!limit", "x"]] } } },
          links: [],
        }),
      );
      return;
    }
    if (mode === "redaction-meta") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          itemId,
          timestamp: "2026-12-07T00:00:00Z",
          attributes: [{ name: "gen_ai.input.messages", type: "str", value: "" }],
          meta: { "gen_ai.input.messages": { meta: { value: { "": { rem: [["@email:replace", "s", 161, 168]] } } } } },
          links: [],
        }),
      );
      return;
    }
    if (mode === "missing-second-span" && isSpan2) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ detail: "Span not indexed yet" }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        itemId,
        timestamp: "2026-12-07T00:00:00Z",
        attributes: [
          {
            name: "gen_ai.input.messages",
            type: "str",
            value: mode === "leak-span2" && isSpan2 ? "Phone jane.doe@example.com" : "[Filtered]",
          },
        ],
        meta: {},
        links: [],
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const apiBaseUrl = `http://127.0.0.1:${addr.port}`;
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const dsn = "https://pub@o1.ingest.us.sentry.io/1";
  const opts = { apiBaseUrl, retryDelayMs: 0, project: "storefront-commerce" };
  const emptyRes = await verifyServerScrubbingReadback(dsn, capture, ["jane.doe@example.com"], opts);
  assert.deepEqual({ checked: emptyRes.checked, masked: emptyRes.masked }, { checked: false, masked: false });
  assert.equal(
    requestedPaths.some(
      (p) =>
        p ===
        `/api/0/projects/acme/storefront-commerce/trace-items/${span1}/?trace_id=${trace1}&item_type=spans`,
    ),
    true,
  );

  mode = "span-id-only";
  const spanIdOnlyRes = await verifyServerScrubbingReadback(dsn, capture, ["jane.doe@example.com"], opts);
  assert.deepEqual(
    { checked: spanIdOnlyRes.checked, masked: spanIdOnlyRes.masked },
    { checked: false, masked: false },
  );

  mode = "truncated-only";
  const truncatedRes = await verifyServerScrubbingReadback(dsn, capture, ["jane.doe@example.com"], opts);
  assert.deepEqual(
    { checked: truncatedRes.checked, masked: truncatedRes.masked },
    { checked: false, masked: false },
  );

  mode = "redaction-meta";
  const redactionMetaRes = await verifyServerScrubbingReadback(dsn, capture, ["jane.doe@example.com"], opts);
  assert.equal(redactionMetaRes.checked, true);
  assert.equal(redactionMetaRes.masked, true);

  mode = "missing-second-span";
  const partialRes = await verifyServerScrubbingReadback(dsn, capture, ["jane.doe@example.com"], opts);
  assert.deepEqual({ checked: partialRes.checked, masked: partialRes.masked }, { checked: false, masked: false });

  mode = "masked-all";
  const maskedRes = await verifyServerScrubbingReadback(dsn, capture, ["jane.doe@example.com"], opts);
  assert.equal(maskedRes.checked, true);
  assert.equal(maskedRes.masked, true);

  mode = "leak-span2";
  const leakRes = await verifyServerScrubbingReadback(dsn, capture, ["jane.doe@example.com"], opts);
  assert.equal(leakRes.checked, true);
  assert.equal(leakRes.masked, false);
});

test("doctorInstall enforces JS lockfiles, required row scenarios, and Python/Laravel SDK readers", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "checker-doctor-multi-"));
  t.after(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  // 1. JS cell missing pnpm-lock.yaml must fail lockfile-present even if node_modules exists.
  const jsDir = path.join(tmp, "js-no-lock");
  fs.cpSync(path.join(repoRootDir(), "examples", "chat", "js-ai-sdk"), jsDir, {
    recursive: true,
    filter: (source) => {
      const base = path.basename(source);
      return base !== "node_modules" && base !== ".next" && base !== "runs" && base !== "pnpm-lock.yaml";
    },
  });
  fs.mkdirSync(path.join(jsDir, "node_modules", "@sentry", "nextjs"), { recursive: true });
  fs.writeFileSync(
    path.join(jsDir, "node_modules", "@sentry", "nextjs", "package.json"),
    JSON.stringify({ name: "@sentry/nextjs", version: "11.23.0" }),
  );
  // Also omit required row scenario `tool-failure` to verify row-scenarios-declared catches it.
  const manifestPath = path.join(jsDir, "example.yaml");
  const rawYaml = fs.readFileSync(manifestPath, "utf8").replace(/\s+tool-failure:\n\s+run:[^\n]+\n\s+turns: 1\n/, "\n");
  fs.writeFileSync(manifestPath, rawYaml, "utf8");

  const jsDoc = doctorInstall(jsDir);
  assert.equal(jsDoc.ok, false);
  assert.equal(jsDoc.checks.find((c) => c.name === "lockfile-present")?.ok, false);
  assert.equal(jsDoc.checks.find((c) => c.name === "row-scenarios-declared")?.ok, false);

  // 2. Python cell with uv.lock + .venv dist-info passes sdk-matches-lock.
  const pyDir = path.join(tmp, "py-cell");
  fs.mkdirSync(path.join(pyDir, ".venv", "lib", "python3.14", "site-packages", "sentry_sdk-3.0.2.dist-info"), {
    recursive: true,
  });
  fs.writeFileSync(
    path.join(pyDir, "example.yaml"),
    `row: background
evidence: task
column: python
framework: pydantic-ai
sdk: "sentry-sdk"
agents: [worker]
entry: cli
baseline: [app.py]
scenarios:
  run: { run: "uv run app.py", turns: 2 }
  tool-failure: { run: "uv run app.py --fail", turns: 1 }
emulate: [ai]
upstreams:
  openrouter: { env: MODEL_BASE_URL, url: https://openrouter.ai/api/v1 }
  github: { env: GITHUB_API_URL, url: https://api.github.com }
`,
  );
  fs.writeFileSync(path.join(pyDir, "emulate.yaml"), "run: []\ntool-failure: []\n");
  fs.writeFileSync(path.join(pyDir, "app.py"), "import os\nos.environ['SENTRY_DSN']\nos.environ['MODEL_BASE_URL']\nos.environ['GITHUB_API_URL']\n");
  fs.writeFileSync(path.join(pyDir, "uv.lock"), '[[package]]\nname = "sentry-sdk"\nversion = "3.0.2"\n');
  fs.writeFileSync(
    path.join(pyDir, ".venv", "lib", "python3.14", "site-packages", "sentry_sdk-3.0.2.dist-info", "METADATA"),
    "Metadata-Version: 2.1\nName: sentry-sdk\nVersion: 3.0.2\n",
  );
  const pyDoc = doctorInstall(pyDir);
  assert.equal(pyDoc.ok, true, JSON.stringify(pyDoc.checks));
  assert.equal(pyDoc.resolvedSdkVersion, "3.0.2");

  // 3. Laravel cell with composer.lock + vendor/composer/installed.json passes sdk-matches-lock.
  const phpDir = path.join(tmp, "laravel-cell");
  fs.mkdirSync(path.join(phpDir, "vendor", "composer"), { recursive: true });
  fs.mkdirSync(path.join(phpDir, "config"), { recursive: true });
  fs.writeFileSync(
    path.join(phpDir, "example.yaml"),
    `row: chat
evidence: turn
column: laravel
framework: laravel-ai
sdk: "sentry/sentry-laravel"
agents: [assistant]
entry: http
baseline: [config/sentry.php]
scenarios:
  two-turns: { run: "php artisan test", turns: 3 }
  tool-failure: { run: "php artisan test", turns: 1 }
  provider-error: { run: "php artisan test", turns: 1, modes: [emulated] }
emulate: [ai]
upstreams:
  openrouter: { env: MODEL_BASE_URL, url: https://openrouter.ai/api/v1 }
`,
  );
  fs.writeFileSync(path.join(phpDir, "emulate.yaml"), "two-turns: []\ntool-failure: []\nprovider-error: []\n");
  fs.writeFileSync(path.join(phpDir, "config", "sentry.php"), "// SENTRY_DSN MODEL_BASE_URL\n");
  fs.writeFileSync(
    path.join(phpDir, "composer.lock"),
    JSON.stringify({ packages: [{ name: "sentry/sentry-laravel", version: "4.31.0" }] }),
  );
  fs.writeFileSync(
    path.join(phpDir, "vendor", "composer", "installed.json"),
    JSON.stringify({ packages: [{ name: "sentry/sentry-laravel", version: "4.31.0" }] }),
  );
  const phpDoc = doctorInstall(phpDir);
  assert.equal(phpDoc.ok, true, JSON.stringify(phpDoc.checks));
  assert.equal(phpDoc.resolvedSdkVersion, "4.31.0");

  // Emulated cell marking an emulated-eligible row scenario (`provider-error`) as `modes: [live]` must fail doctor.
  const modeMismatchDir = path.join(tmp, "mode-mismatch");
  fs.cpSync(phpDir, modeMismatchDir, { recursive: true });
  const phpManifestPath = path.join(modeMismatchDir, "example.yaml");
  fs.writeFileSync(
    phpManifestPath,
    fs.readFileSync(phpManifestPath, "utf8").replace("modes: [emulated]", "modes: [live]"),
    "utf8",
  );
  const mismatchDoc = doctorInstall(modeMismatchDir);
  assert.equal(mismatchDoc.checks.find((c) => c.name === "row-scenarios-declared")?.ok, false);

  // Emulated cell excluding `emulated` from privacy `off` scenario (`zdr-tenant`) must fail privacy-scenarios-valid.
  const privacyMismatchDir = path.join(tmp, "privacy-mode-mismatch");
  fs.cpSync(path.join(repoRootDir(), "examples", "chat", "js-ai-sdk"), privacyMismatchDir, {
    recursive: true,
    filter: (source) => {
      const base = path.basename(source);
      return base !== "node_modules" && base !== ".next" && base !== "runs";
    },
  });
  const privYamlPath = path.join(privacyMismatchDir, "example.yaml");
  fs.writeFileSync(
    privYamlPath,
    fs.readFileSync(privYamlPath, "utf8").replace(
      "  zdr-tenant:\n    run: pnpm scenario zdr-tenant\n    turns: 1\n",
      "  zdr-tenant:\n    run: pnpm scenario zdr-tenant\n    turns: 1\n    modes: [live]\n",
    ),
    "utf8",
  );
  const privMismatchDoc = doctorInstall(privacyMismatchDir);
  assert.equal(privMismatchDoc.checks.find((c) => c.name === "privacy-scenarios-valid")?.ok, false);

  // Privacy `scrub-probe` excluding `live` mode must fail privacy-scenarios-valid so server masking cannot be skipped.
  const scrubProbeModeDir = path.join(tmp, "scrub-probe-mode-mismatch");
  fs.cpSync(pyDir, scrubProbeModeDir, { recursive: true });
  fs.writeFileSync(
    path.join(scrubProbeModeDir, "example.yaml"),
    `row: background
evidence: task
column: python
framework: pydantic-ai
sdk: "sentry-sdk"
agents: [worker]
entry: cli
baseline: [app.py]
scenarios:
  run: { run: "uv run app.py", turns: 2 }
  tool-failure: { run: "uv run app.py --fail", turns: 1 }
  scrub-probe: { run: "uv run app.py --probe", turns: 1, modes: [emulated] }
emulate: [ai]
upstreams:
  openrouter: { env: MODEL_BASE_URL, url: https://openrouter.ai/api/v1 }
privacy:
  - pattern: pii-redaction
    off: run
    on: scrub-probe
    seeded: ["jane.doe@example.com"]
`,
  );
  fs.writeFileSync(path.join(scrubProbeModeDir, "emulate.yaml"), "run: []\ntool-failure: []\nscrub-probe: []\n");
  const scrubMismatchDoc = doctorInstall(scrubProbeModeDir);
  assert.equal(scrubMismatchDoc.checks.find((c) => c.name === "privacy-scenarios-valid")?.ok, false);

  // Declaring `pii-redaction` without `on: scrub-probe` must also fail privacy-scenarios-valid.
  const missingProbeDir = path.join(tmp, "missing-scrub-probe");
  fs.cpSync(pyDir, missingProbeDir, { recursive: true });
  fs.writeFileSync(
    path.join(missingProbeDir, "example.yaml"),
    `row: background
evidence: task
column: python
framework: pydantic-ai
sdk: "sentry-sdk"
agents: [worker]
entry: cli
baseline: [app.py]
scenarios:
  run: { run: "uv run app.py", turns: 2 }
  tool-failure: { run: "uv run app.py --fail", turns: 1 }
emulate: [ai]
upstreams:
  openrouter: { env: MODEL_BASE_URL, url: https://openrouter.ai/api/v1 }
privacy:
  - pattern: pii-redaction
    off: run
    seeded: ["jane.doe@example.com"]
`,
  );
  const missingProbeDoc = doctorInstall(missingProbeDir);
  assert.equal(missingProbeDoc.checks.find((c) => c.name === "privacy-scenarios-valid")?.ok, false);

  // Rust cell without cargo offline metadata must fail sdk-matches-lock even when Cargo.lock + target/ exist.
  const rustDir = path.join(tmp, "rust-cell");
  fs.mkdirSync(path.join(rustDir, "target"), { recursive: true });
  fs.mkdirSync(path.join(rustDir, "src"), { recursive: true });
  fs.writeFileSync(
    path.join(rustDir, "example.yaml"),
    `row: background
evidence: task
column: rust
framework: custom
sdk: "sentry"
agents: [worker]
entry: cli
baseline: [src/main.rs]
scenarios:
  run: { run: "cargo run", turns: 1 }
  tool-failure: { run: "cargo run -- --fail", turns: 1 }
emulate: [ai]
upstreams:
  openrouter: { env: MODEL_BASE_URL, url: https://openrouter.ai/api/v1 }
`,
  );
  fs.writeFileSync(path.join(rustDir, "emulate.yaml"), "run: []\ntool-failure: []\n");
  fs.writeFileSync(path.join(rustDir, "src", "main.rs"), "// SENTRY_DSN MODEL_BASE_URL\n");
  fs.writeFileSync(path.join(rustDir, "Cargo.toml"), "[broken toml");
  fs.writeFileSync(path.join(rustDir, "Cargo.lock"), '[[package]]\nname = "sentry"\nversion = "0.42.0"\n');
  const rustDoc = doctorInstall(rustDir);
  assert.equal(rustDoc.checks.find((c) => c.name === "sdk-matches-lock")?.ok, false);
});

test("ledger lint rejects unmarked Sentry calls and non-1.0 tracesSampleRate, and report never fabricates check counts", (t) => {
  const realLint = runLedgerLint({ repoRoot: repoRootDir() });
  assert.equal(realLint.ok, true);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "checker-ledger-test-"));
  t.after(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  const srcCell = path.join(repoRootDir(), "examples", "chat", "js-ai-sdk");
  const dstCell = path.join(tmpRoot, "examples", "chat", "js-ai-sdk");
  fs.cpSync(srcCell, dstCell, {
    recursive: true,
    filter: (source) => {
      const base = path.basename(source);
      return base !== "node_modules" && base !== ".next" && base !== "runs";
    },
  });
  const ledger = "tools/checker/ledger/apps/chat/js-ai-sdk.yaml";
  fs.cpSync(path.join(repoRootDir(), ledger), path.join(tmpRoot, ledger));
  const record = YAML.parse(fs.readFileSync(path.join(tmpRoot, ledger), "utf8"));
  const exceptions = record["expected-failures"]?.length ?? 0;
  fs.mkdirSync(path.join(tmpRoot, "docs", "system"), { recursive: true });
  fs.cpSync(path.join(repoRootDir(), "docs", "system", "drafts"), path.join(tmpRoot, "docs", "system", "drafts"), {
    recursive: true,
  });

  // Before any run summary exists, ledger report must not fabricate passed check numbers.
  assert.equal(runLedgerReport({ repoRoot: tmpRoot }), true);
  const generatedTable = fs.readFileSync(path.join(tmpRoot, "docs", "system", "ledger-table.md"), "utf8");
  const generatedCsv = fs.readFileSync(path.join(tmpRoot, "docs", "system", "metrics.csv"), "utf8");
  assert.equal(generatedTable.includes(`| — | ${exceptions} |`), true);
  assert.equal(generatedCsv.trim().endsWith(`,,${exceptions}`), true);

  // Partial --scenario run summary (fullRun: false) must not overwrite check counts in ledger report.
  const partialSummaryDir = path.join(tmpRoot, "runs", "examples", "chat", "js-ai-sdk");
  fs.mkdirSync(partialSummaryDir, { recursive: true });
  fs.writeFileSync(
    path.join(partialSummaryDir, "summary.json"),
    JSON.stringify({
      sdkVersion: "11.23.0",
      mode: "emulated",
      fullRun: false,
      scenarios: [{ scenario: "two-turns", checks: [{ id: "turn-is-one-trace", level: "required", status: "pass" }] }],
    }),
  );
  assert.equal(runLedgerReport({ repoRoot: tmpRoot }), true);
  assert.equal(
    fs.readFileSync(path.join(tmpRoot, "docs", "system", "ledger-table.md"), "utf8").includes(`| — | ${exceptions} |`),
    true,
  );
  assert.equal(
    fs.readFileSync(path.join(tmpRoot, "docs", "system", "metrics.csv"), "utf8").trim().endsWith(`,,${exceptions}`),
    true,
  );

  // Python multiline conditional expression on traces_sample_rate must trigger pattern hit, while inline comment on 1.0 passes.
  const condPyHits = scanFileSentryPatterns({
    column: "python",
    framework: "pydantic-ai",
    relPath: "app.py",
    isBaselineFile: true,
    content: "sentry_sdk.init(\n  dsn=os.environ['SENTRY_DSN'],\n  traces_sample_rate=1.0\n  if debug else 0.1,\n)\n",
  });
  assert.equal(condPyHits.some((h) => h.pattern.includes("traces_sample_rate")), true);
  const cleanPyHits = scanFileSentryPatterns({
    column: "python",
    framework: "pydantic-ai",
    relPath: "app.py",
    isBaselineFile: true,
    content: "sentry_sdk.init(dsn=os.environ['SENTRY_DSN'], traces_sample_rate=1.0  # full capture\n)\n",
  });
  assert.deepEqual(cleanPyHits, []);

  // Published Laravel config/sentry.php env expression is baseline, while tuned 0.25 fails.
  const cleanLaravelHits = scanFileSentryPatterns({
    column: "laravel",
    framework: "laravel-ai",
    relPath: "config/sentry.php",
    isBaselineFile: true,
    content:
      "<?php\nreturn ['traces_sample_rate' => env('SENTRY_TRACES_SAMPLE_RATE') === null ? null : (float) env('SENTRY_TRACES_SAMPLE_RATE')];\n",
  });
  assert.deepEqual(cleanLaravelHits, []);
  const badLaravelHits = scanFileSentryPatterns({
    column: "laravel",
    framework: "laravel-ai",
    relPath: "config/sentry.php",
    isBaselineFile: true,
    content: "<?php\nreturn ['traces_sample_rate' => 0.25];\n",
  });
  assert.equal(badLaravelHits.some((h) => h.pattern.includes("traces_sample_rate")), true);

  // Unmarked Sentry call + tuned tracesSampleRate: 0.25 must fail lint.
  const routeFile = path.join(dstCell, "app", "api", "chat", "route.ts");
  fs.appendFileSync(routeFile, '\nSentry.addBreadcrumb({ message: "unmarked-test-line" });\n', "utf8");
  const clientFile = path.join(dstCell, "instrumentation-client.ts");
  fs.writeFileSync(
    clientFile,
    fs.readFileSync(clientFile, "utf8").replace("tracesSampleRate: 1.0,", "tracesSampleRate: 0.25,"),
    "utf8",
  );

  const brokenLint = runLedgerLint({ repoRoot: tmpRoot });
  assert.equal(brokenLint.ok, false);
  const errs = brokenLint.results.flatMap((r) => r.errors);
  assert.equal(errs.some((e) => e.includes("app/api/chat/route.ts")), true);
  assert.equal(errs.some((e) => e.includes("instrumentation-client.ts") && e.includes("tracesSampleRate")), true);
});
