import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import zlib from "node:zlib";
import { evaluateScenario } from "../src/evaluator/index.ts";
import type { ScenarioEvaluation } from "../src/evaluator/types.ts";
import { deduplicateSpans, isAgentSpan, isDbSpan, isModelCallSpan, isToolSpan } from "../src/evaluator/tree.ts";
import type { ExampleManifest } from "../src/manifest.ts";
import { LocalReceiver, parseSentryDsn } from "../src/receiver/server.ts";
import { startSentryLocal } from "../src/receiver/sentry-local.ts";
import { checkerFixturesDir, loadCaptureFile, loadJsSpanV2Fixture } from "./fixture-loader.ts";

test("live forwarding rejects the Mealbot workshop DSN before sending any telemetry", () => {
  const forwardDsn = "https://public@o1.ingest.us.sentry.io/4511872415760384";
  assert.throws(() => new LocalReceiver({ forwardDsn }), /slack-agent-eve/);
});

function checkStatus(evaluation: ScenarioEvaluation, id: string) {
  const found = evaluation.checks.find((c) => c.id === id);
  assert.ok(found, `Missing check "${id}"`);
  return found;
}

function evalCapture(
  manifest: ExampleManifest,
  scenarioName: string,
  capture: ReturnType<typeof loadJsSpanV2Fixture>["capture"],
  recordedCalls: ReturnType<typeof loadJsSpanV2Fixture>["calls"],
  recordedModelCalls: number,
): ScenarioEvaluation {
  return evaluateScenario(
    {
      cell: "chat/js-ai-sdk",
      manifest,
      scenarioName,
      mode: "emulated",
      capture,
      recordedCalls,
    },
    {
      didHappen: true,
      blocked: false,
      exitCode: 0,
      recordedModelCalls,
      strictModeMisses: 0,
      costUsd: 0,
    },
  );
}

test("Sentry Local + evaluator handles real JS span.v2 envelopes (plain and gzip)", async () => {
  await using receiver = await startSentryLocal("wire-span-v2");

  const fx = loadJsSpanV2Fixture("two-turns");
  const { lines } = loadCaptureFile(path.join(checkerFixturesDir(), "js-span-v2", "two-turns", "capture.ndjson"));
  const { envelopeUrl } = parseSentryDsn(receiver.dsn);

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].rawUtf8;
    const useGzip = i % 2 === 1;
    const body = useGzip ? zlib.gzipSync(Buffer.from(raw, "utf8")) : Buffer.from(raw, "utf8");
    const res = await fetch(envelopeUrl, {
      method: "POST",
      headers: {
        "content-type": "application/x-sentry-envelope",
        ...(useGzip ? { "content-encoding": "gzip" } : {}),
      },
      body: new Uint8Array(body),
    });
    assert.equal(res.status, 200);
  }

  const capture = await receiver.finish();
  assert.deepEqual(capture.rawTexts, lines.map((line) => line.rawUtf8));
  assert.deepEqual(capture.failures, []);
  assert.ok(capture.spans.some((s) => s.source === "span.v2"));

  const evaluation = evalCapture(fx.manifest, "two-turns", capture, fx.calls, fx.calls.length);
  assert.equal(evaluation.passed, true);
  assert.equal(checkStatus(evaluation, "model-calls-complete").status, "pass");
  assert.equal(checkStatus(evaluation, "token-math").status, "pass");
  assert.equal(checkStatus(evaluation, "turn-is-one-trace").status, "pass");
});

test("Sentry Local keeps a length-framed Python envelope delivered after the scenario exits", async () => {
  await using receiver = await startSentryLocal("wire-python-3");

  const pyFixturePath = path.join(checkerFixturesDir(), "wire-formats", "python-sentry.ndjson");
  const { lines } = loadCaptureFile(pyFixturePath);
  assert.equal(lines.length, 1);

  const { envelopeUrl } = parseSentryDsn(receiver.dsn);
  const [capture, res] = await Promise.all([
    receiver.finish(),
    delay(500).then(() => fetch(envelopeUrl, {
      method: "POST",
      headers: { "content-type": "application/x-sentry-envelope" },
      body: lines[0].rawUtf8,
    })),
  ]);
  assert.equal(res.status, 200);
  assert.deepEqual(capture.rawTexts, lines.map((line) => line.rawUtf8));
  assert.deepEqual(capture.failures, []);
  assert.equal(capture.spans.length, 5);
  assert.equal(capture.spans.some((s) => s.data["sentry.sdk.name"] === "sentry.python"), true);

  const base = loadJsSpanV2Fixture("two-turns");
  const oneTurnManifest: ExampleManifest = {
    ...base.manifest,
    scenarios: { "one-turn": { name: "one-turn", run: "", turns: 1 } },
    privacy: [],
    expectedFailures: [],
  };

  const pyEval = evalCapture(oneTurnManifest, "one-turn", capture, [], 1);
  assert.equal(pyEval.passed, true);
  assert.equal(checkStatus(pyEval, "model-calls-complete").status, "pass");
  assert.equal(checkStatus(pyEval, "agents-named").status, "pass");
  assert.equal(checkStatus(pyEval, "agent-name-on-children").status, "pass");
  assert.equal(checkStatus(pyEval, "tools-under-agent").status, "pass");
  assert.equal(checkStatus(pyEval, "app-spans-under-tool").status, "pass");
  assert.equal(checkStatus(pyEval, "turn-is-one-trace").status, "pass");
});

test("LocalReceiver + evaluator handles @sentry/node static transaction envelopes + legacy transaction/event/log/check_in items", async (t) => {
  const receiver = new LocalReceiver();
  await receiver.start();
  t.after(async () => {
    await receiver.stop();
  });

  const txFixturePath = path.join(checkerFixturesDir(), "wire-formats", "js-transaction.ndjson");
  const { lines } = loadCaptureFile(txFixturePath);
  assert.equal(lines.length, 1);

  const { projectId } = receiver.registerRun("wire-js-tx");
  const res = await fetch(`${receiver.baseUrl}/api/${projectId}/envelope/`, {
    method: "POST",
    headers: { "content-type": "application/x-sentry-envelope" },
    body: lines[0].rawUtf8,
  });
  assert.equal(res.status, 200);

  const capture = receiver.getCapture("wire-js-tx");
  assert.deepEqual(capture.failures, []);
  assert.equal(capture.spans.length, 5);
  assert.ok(capture.spans.some((s) => s.source === "transaction" && s.op === "http.server"));
  assert.ok(capture.spans.some((s) => s.source === "transaction" && s.op === "db"));

  const base = loadJsSpanV2Fixture("two-turns");
  const oneTurnManifest: ExampleManifest = {
    ...base.manifest,
    scenarios: { "one-turn": { name: "one-turn", run: "", turns: 1 } },
    privacy: [],
    expectedFailures: [],
  };

  const txEval = evalCapture(oneTurnManifest, "one-turn", capture, [], 1);
  assert.equal(txEval.passed, true);
  assert.equal(checkStatus(txEval, "agents-named").status, "pass");
  assert.equal(checkStatus(txEval, "agent-name-on-children").status, "pass");
  assert.equal(checkStatus(txEval, "tools-under-agent").status, "pass");
  assert.equal(checkStatus(txEval, "app-spans-under-tool").status, "pass");

  // Pure legacy transaction envelope + event/log/check_in items
  const rootSpan = capture.spans.find((s) => s.op === "http.server")!;
  const childSpans = capture.spans
    .filter((s) => s.span_id !== rootSpan.span_id)
    .map((s) => ({
      span_id: s.span_id,
      trace_id: s.trace_id,
      parent_span_id: s.parent_span_id,
      op: s.op,
      description: s.description,
      start_timestamp: s.start_timestamp,
      timestamp: s.timestamp,
      status: s.status ?? "ok",
      data: s.data,
    }));

  const legacyTxPayload = JSON.stringify({
    type: "transaction",
    event_id: "legacy-tx-1",
    transaction: rootSpan.description,
    start_timestamp: rootSpan.start_timestamp,
    timestamp: rootSpan.timestamp,
    contexts: {
      trace: {
        trace_id: rootSpan.trace_id,
        span_id: rootSpan.span_id,
        op: rootSpan.op,
        status: "ok",
        data: rootSpan.data,
      },
    },
    spans: childSpans,
  });
  const errorPayload = JSON.stringify({
    event_id: "err-1",
    level: "error",
    message: "legacy tool exception",
    tags: { "gen_ai.conversation.id": "chat-tx-fixture-1" },
    contexts: { trace: { trace_id: rootSpan.trace_id, span_id: rootSpan.span_id } },
  });
  const logPayload = JSON.stringify({
    items: [
      {
        timestamp: rootSpan.timestamp,
        trace_id: rootSpan.trace_id,
        span_id: rootSpan.span_id,
        severity_text: "info",
        body: "tool ran",
        attributes: { "gen_ai.conversation.id": { value: "chat-tx-fixture-1", type: "string" } },
      },
    ],
  });
  const checkInPayload = JSON.stringify({
    check_in_id: "chk-1",
    monitor_slug: "nightly-sync",
    status: "ok",
    duration: 1.2,
    contexts: { trace: { trace_id: rootSpan.trace_id } },
  });

  const legacyEnvelope = [
    JSON.stringify({ event_id: "legacy-tx-1" }),
    JSON.stringify({ type: "transaction" }),
    legacyTxPayload,
    JSON.stringify({ type: "event" }),
    errorPayload,
    JSON.stringify({ type: "log" }),
    logPayload,
    JSON.stringify({ type: "check_in" }),
    checkInPayload,
  ].join("\n") + "\n";

  const { projectId: legacyProj } = receiver.registerRun("wire-legacy-tx");
  const legacyRes = await fetch(`${receiver.baseUrl}/api/${legacyProj}/envelope/`, {
    method: "POST",
    headers: { "content-type": "application/x-sentry-envelope" },
    body: legacyEnvelope,
  });
  assert.equal(legacyRes.status, 200);

  const legacyCapture = receiver.getCapture("wire-legacy-tx");
  assert.deepEqual(legacyCapture.failures, []);
  assert.equal(legacyCapture.spans.length, 5);
  assert.equal(legacyCapture.spans.every((s) => s.source === "transaction"), true);
  assert.equal(legacyCapture.events.length, 1);
  assert.equal(legacyCapture.logs.length, 1);
  assert.equal(legacyCapture.checkIns.length, 1);

  const legacyEval = evalCapture(oneTurnManifest, "one-turn", legacyCapture, [], 1);
  assert.equal(legacyEval.passed, true);
  assert.equal(checkStatus(legacyEval, "errors-in-turn-trace").status, "pass");
  assert.equal(checkStatus(legacyEval, "errors-carry-conversation").status, "pass");
  assert.equal(checkStatus(legacyEval, "logs-carry-conversation").status, "pass");

  legacyCapture.logs.push({ timestamp: rootSpan.start_timestamp - 1, trace_id: "startup", body: "service started", attributes: {} });
  const withStartup = evalCapture(oneTurnManifest, "one-turn", legacyCapture, [], 1);
  assert.equal(checkStatus(withStartup, "logs-carry-conversation").status, "pass");
  legacyCapture.logs.push({ timestamp: rootSpan.timestamp, body: "lost context", attributes: {} });
  const lostTrace = evalCapture(oneTurnManifest, "one-turn", legacyCapture, [], 1);
  assert.equal(checkStatus(lostTrace, "logs-carry-conversation").status, "inconclusive");
  legacyCapture.logs.pop();
  legacyCapture.logs[0].attributes["gen_ai.conversation.id"] = "another-turn";
  const wrongTurn = evalCapture(oneTurnManifest, "one-turn", legacyCapture, [], 1);
  assert.equal(checkStatus(wrongTurn, "logs-carry-conversation").status, "fail");
  assert.doesNotMatch(JSON.stringify(wrongTurn.checks), /tool ran|service started/);
});

test("LocalReceiver + evaluator handles OTLP JSON and real OpenTelemetry OTLP Protobuf (plain and gzip)", async (t) => {
  const receiver = new LocalReceiver();
  await receiver.start();
  t.after(async () => {
    await receiver.stop();
  });

  const base = loadJsSpanV2Fixture("two-turns");
  const otlpJsonManifest: ExampleManifest = {
    ...base.manifest,
    scenarios: { "one-turn": { name: "one-turn", run: "", turns: 1 } },
    privacy: [],
  };
  const otlpProtoManifest: ExampleManifest = {
    ...base.manifest,
    scenarios: { "one-turn": { name: "one-turn", run: "", turns: 1 } },
    privacy: [],
    expectedFailures: [],
  };
  const otlpJsonBuf = fs.readFileSync(path.join(checkerFixturesDir(), "wire-formats", "otlp-json.json"));
  const otlpBinBuf = fs.readFileSync(path.join(checkerFixturesDir(), "wire-formats", "otlp-protobuf.bin"));

  // 1. OTLP JSON
  const { projectId: jsonProj } = receiver.registerRun("wire-otlp-json");
  const jsonRes = await fetch(`${receiver.baseUrl}/api/${jsonProj}/integration/otlp/v1/traces`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: new Uint8Array(otlpJsonBuf),
  });
  assert.equal(jsonRes.status, 200);
  const jsonCapture = receiver.getCapture("wire-otlp-json");
  assert.deepEqual(jsonCapture.failures, []);
  assert.equal(jsonCapture.spans.length, 11);
  assert.equal(jsonCapture.spans.every((s) => s.source === "otlp"), true);
  assert.ok(jsonCapture.spans.some(isAgentSpan));
  assert.ok(jsonCapture.spans.some(isModelCallSpan));
  assert.ok(jsonCapture.spans.some(isToolSpan));
  assert.ok(jsonCapture.spans.some(isDbSpan));

  const jsonEval = evalCapture(otlpJsonManifest, "one-turn", jsonCapture, base.calls.slice(0, 2), 2);
  assert.equal(jsonEval.passed, true);
  assert.equal(checkStatus(jsonEval, "model-calls-complete").status, "pass");
  assert.equal(checkStatus(jsonEval, "token-math").status, "pass");
  assert.equal(checkStatus(jsonEval, "turn-is-one-trace").status, "pass");
  assert.equal(checkStatus(jsonEval, "app-spans-under-tool").status, "pass");

  // 2. Real OpenTelemetry SDK OTLP Protobuf (plain + gzip)
  for (const [idx, useGzip] of [false, true].entries()) {
    const runId = `wire-otlp-proto-${idx}`;
    const { projectId: protoProj } = receiver.registerRun(runId);
    const body = useGzip ? zlib.gzipSync(otlpBinBuf) : otlpBinBuf;
    const protoRes = await fetch(`${receiver.baseUrl}/api/${protoProj}/integration/otlp/v1/traces`, {
      method: "POST",
      headers: {
        "content-type": "application/x-protobuf",
        ...(useGzip ? { "content-encoding": "gzip" } : {}),
      },
      body: new Uint8Array(body),
    });
    assert.equal(protoRes.status, 200);
    assert.equal(protoRes.headers.get("content-type"), "application/x-protobuf");
    assert.equal((await protoRes.arrayBuffer()).byteLength, 0);
    const protoCapture = receiver.getCapture(runId);
    assert.deepEqual(protoCapture.failures, []);
    assert.equal(protoCapture.spans.length, 5);
    assert.equal(protoCapture.spans.every((s) => s.source === "otlp"), true);
    assert.equal(protoCapture.spans.some((s) => s.data["service.name"] === "storefront-otel"), true);

    const protoEval = evalCapture(otlpProtoManifest, "one-turn", protoCapture, [], 1);
    assert.equal(protoEval.passed, true);
    assert.equal(checkStatus(protoEval, "agents-named").status, "pass");
    assert.equal(checkStatus(protoEval, "agent-name-on-children").status, "pass");
    assert.equal(checkStatus(protoEval, "model-calls-complete").status, "pass");
    assert.equal(checkStatus(protoEval, "token-math").status, "pass");
    assert.equal(checkStatus(protoEval, "turn-is-one-trace").status, "pass");
    assert.equal(checkStatus(protoEval, "app-spans-under-tool").status, "pass");

    if (!useGzip) {
      const scrubPassManifest: ExampleManifest = {
        ...otlpProtoManifest,
        scenarios: { "scrub-probe": { name: "scrub-probe", run: "", turns: 1 } },
        privacy: [
          {
            pattern: "pii-redaction",
            off: "one-turn",
            on: "scrub-probe",
            seeded: ["find me a hoodie"],
          },
        ],
      };
      const scrubPass = evaluateScenario(
        {
          cell: "chat/js-ai-sdk",
          manifest: scrubPassManifest,
          scenarioName: "scrub-probe",
          mode: "emulated",
          capture: protoCapture,
          recordedCalls: [],
        },
        {
          didHappen: true,
          blocked: false,
          exitCode: 0,
          recordedModelCalls: 1,
          strictModeMisses: 0,
          costUsd: 0,
        },
      );
      assert.equal(checkStatus(scrubPass, "seeded-values-absent").status, "pass");

      const scrubFailManifest: ExampleManifest = {
        ...scrubPassManifest,
        privacy: [
          {
            pattern: "pii-redaction",
            off: "one-turn",
            on: "scrub-probe",
            seeded: ["storefront-otel"],
          },
        ],
      };
      const scrubFail = evaluateScenario(
        {
          cell: "chat/js-ai-sdk",
          manifest: scrubFailManifest,
          scenarioName: "scrub-probe",
          mode: "emulated",
          capture: protoCapture,
          recordedCalls: [],
        },
        {
          didHappen: true,
          blocked: false,
          exitCode: 0,
          recordedModelCalls: 1,
          strictModeMisses: 0,
          costUsd: 0,
        },
      );
      assert.equal(checkStatus(scrubFail, "seeded-values-absent").status, "fail");
    }
  }

  // OTLP Protobuf serializer preserves status.message and links[].attributes outside exempt AI attrs.
  const encodeVarint = (n: bigint | number): Buffer => {
    let v = typeof n === "bigint" ? n : BigInt(n);
    const bytes: number[] = [];
    while (v >= 0x80n) {
      bytes.push(Number((v & 0x7fn) | 0x80n));
      v >>= 7n;
    }
    bytes.push(Number(v));
    return Buffer.from(bytes);
  };
  const encodeLd = (fieldNum: number, payload: Buffer): Buffer =>
    Buffer.concat([encodeVarint((fieldNum << 3) | 2), encodeVarint(payload.length), payload]);
  const encodeStr = (fieldNum: number, val: string): Buffer =>
    encodeLd(fieldNum, Buffer.from(val, "utf8"));
  const encodeFixed64 = (fieldNum: number, val: bigint): Buffer => {
    const out = Buffer.alloc(9);
    out[0] = (fieldNum << 3) | 1;
    out.writeBigUInt64LE(val, 1);
    return out;
  };
  const encodeKvStr = (key: string, val: string): Buffer =>
    encodeLd(9, Buffer.concat([encodeStr(1, key), encodeLd(2, encodeStr(1, val))]));

  const buildProtoEnvelope = (opts: {
    statusMessage?: string;
    linkEmail?: string;
    linkBytesEmail?: string;
  }): Buffer => {
    const traceId = Buffer.from("0102030405060708090a0b0c0d0e0f10", "hex");
    const spanId = Buffer.from("0102030405060708", "hex");
    const spanParts: Buffer[] = [
      encodeLd(1, traceId),
      encodeLd(2, spanId),
      encodeStr(5, "chat gpt-5.6-luna"),
      encodeFixed64(7, 1_700_000_000_000_000_000n),
      encodeFixed64(8, 1_700_000_001_000_000_000n),
      encodeKvStr("gen_ai.operation.name", "chat"),
      encodeKvStr("gen_ai.request.model", "gpt-5.6-luna"),
      encodeKvStr("gen_ai.input.messages", "Contact jane.doe@example.com"),
    ];
    if (opts.linkEmail) {
      const linkKv = encodeLd(4, Buffer.concat([encodeStr(1, "user.contact"), encodeLd(2, encodeStr(1, opts.linkEmail))]));
      const linkMsg = Buffer.concat([encodeLd(1, traceId), encodeLd(2, Buffer.from("1112131415161718", "hex")), linkKv]);
      spanParts.push(encodeLd(13, linkMsg));
    }
    if (opts.linkBytesEmail) {
      const linkKv = encodeLd(
        4,
        Buffer.concat([encodeStr(1, "user.contact_bytes"), encodeLd(2, encodeStr(7, opts.linkBytesEmail))]),
      );
      const linkMsg = Buffer.concat([encodeLd(1, traceId), encodeLd(2, Buffer.from("1112131415161718", "hex")), linkKv]);
      spanParts.push(encodeLd(13, linkMsg));
    }
    if (opts.statusMessage) {
      const statusMsg = Buffer.concat([encodeStr(2, opts.statusMessage), encodeVarint((3 << 3) | 0), encodeVarint(2)]);
      spanParts.push(encodeLd(15, statusMsg));
    }
    const scopeSpans = encodeLd(2, Buffer.concat(spanParts));
    const resourceSpans = encodeLd(2, scopeSpans);
    return encodeLd(1, resourceSpans);
  };

  const probeManifest: ExampleManifest = {
    ...otlpProtoManifest,
    scenarios: { "scrub-probe": { name: "scrub-probe", run: "", turns: 1 } },
    privacy: [
      {
        pattern: "pii-redaction",
        off: "one-turn",
        on: "scrub-probe",
        seeded: ["jane.doe@example.com"],
      },
    ],
  };

  for (const variant of [
    { name: "exempt-only", payload: buildProtoEnvelope({}), expectedStatus: "pass" as const },
    {
      name: "status-message-leak",
      payload: buildProtoEnvelope({ statusMessage: "Failed for jane.doe@example.com" }),
      expectedStatus: "fail" as const,
    },
    {
      name: "link-attr-leak",
      payload: buildProtoEnvelope({ linkEmail: "jane.doe@example.com" }),
      expectedStatus: "fail" as const,
    },
    {
      name: "link-bytes-leak",
      payload: buildProtoEnvelope({ linkBytesEmail: "jane.doe@example.com" }),
      expectedStatus: "fail" as const,
    },
  ]) {
    const runId = `wire-otlp-scrub-${variant.name}`;
    const { projectId: pId } = receiver.registerRun(runId);
    const res = await fetch(`${receiver.baseUrl}/api/${pId}/integration/otlp/v1/traces`, {
      method: "POST",
      headers: { "content-type": "application/x-protobuf" },
      body: new Uint8Array(variant.payload),
    });
    assert.equal(res.status, 200);
    const cap = receiver.getCapture(runId);
    assert.deepEqual(cap.failures, []);
    const evaluated = evalCapture(probeManifest, "scrub-probe", cap, [], 1);
    assert.equal(checkStatus(evaluated, "seeded-values-absent").status, variant.expectedStatus);
  }
});

test("deduplicateSpans preserves parent_span_id, links, tags, user, and is_segment when a later duplicate omits them", () => {
  const traceId = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const merged = deduplicateSpans([
    {
      span_id: "1111111111111111",
      trace_id: traceId,
      parent_span_id: "0000000000000001",
      op: "gen_ai.invoke_agent",
      description: "invoke_agent worker",
      start_timestamp: 100,
      timestamp: 101,
      data: { "gen_ai.agent.name": "worker", "keep.me": "yes" },
      tags: { env: "test" },
      user: { id: "u-1" },
      status: "ok",
      is_segment: true,
      links: [
        {
          trace_id: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          span_id: "2222222222222222",
          attributes: { role: "lead" },
        },
      ],
      source: "span.v2",
    },
    {
      span_id: "1111111111111111",
      trace_id: traceId,
      parent_span_id: undefined,
      op: "",
      description: undefined,
      start_timestamp: 100,
      timestamp: 102,
      data: { "keep.me": undefined, "extra.attr": 42 },
      tags: undefined,
      user: undefined,
      status: undefined,
      is_segment: undefined,
      links: undefined,
      source: "transaction",
    },
  ]);

  assert.equal(merged.length, 1);
  const [span] = merged;
  assert.equal(span.parent_span_id, "0000000000000001");
  assert.equal(span.op, "gen_ai.invoke_agent");
  assert.equal(span.description, "invoke_agent worker");
  assert.equal(span.status, "ok");
  assert.equal(span.is_segment, true);
  assert.deepEqual(span.tags, { env: "test" });
  assert.deepEqual(span.user, { id: "u-1" });
  assert.deepEqual(span.data, { "gen_ai.agent.name": "worker", "keep.me": "yes", "extra.attr": 42 });
  assert.deepEqual(span.links, [
    {
      trace_id: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      span_id: "2222222222222222",
      attributes: { role: "lead" },
    },
  ]);
});
