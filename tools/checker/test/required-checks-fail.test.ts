import assert from "node:assert/strict";
import test from "node:test";
import { attachOutcomes, recoveredChecks, storedSpan } from "../src/evaluator/outcomes.ts";
import { evaluateScenario } from "../src/evaluator/index.ts";
import { CONTENT_ATTRIBUTES } from "../src/evaluator/privacy-checks.ts";
import type { EvaluationContext, ServerScrubReadback } from "../src/evaluator/types.ts";
import { buildSpanTree, isAgentSpan, isDbSpan, isModelCallSpan, isToolSpan, spanKey } from "../src/evaluator/tree.ts";
import type { ScenarioEvaluation } from "../src/evaluator/types.ts";
import type { ExampleManifest } from "../src/manifest.ts";
import { loadJsFlueRunCapture, loadJsSpanV2Fixture } from "./fixture-loader.ts";

function checkStatus(evaluation: ScenarioEvaluation, id: string) {
  const found = evaluation.checks.find((c) => c.id === id);
  assert.ok(found, `Missing check result for "${id}"`);
  return found;
}

function evalFixture(
  manifest: ExampleManifest,
  scenarioName: string,
  capture: ReturnType<typeof loadJsSpanV2Fixture>["capture"],
  calls: ReturnType<typeof loadJsSpanV2Fixture>["calls"],
  options: {
    didHappen?: boolean;
    mode?: "emulated" | "live";
    serverScrubReadback?: ServerScrubReadback;
  } = {},
): ScenarioEvaluation {
  const didHappen = options.didHappen ?? true;
  const ctx: Omit<EvaluationContext, "tree"> = {
    cell: manifest.row === "coding-factory" ? "coding-factory/js-pi-durable" : "chat/js-ai-sdk",
    manifest,
    scenarioName,
    mode: options.mode ?? "emulated",
    capture,
    recordedCalls: calls,
    ...(options.serverScrubReadback ? { serverScrubReadback: options.serverScrubReadback } : {}),
  };
  return evaluateScenario(ctx, {
    didHappen,
    blocked: false,
    exitCode: didHappen ? 0 : 1,
    recordedModelCalls: calls.length,
    strictModeMisses: 0,
    costUsd: 0,
  });
}

function withPatchedAgentNames(fixture: ReturnType<typeof loadJsSpanV2Fixture>): void {
  for (const s of fixture.capture.spans) {
    if (isAgentSpan(s) || isModelCallSpan(s) || isToolSpan(s)) {
      s.data["gen_ai.agent.name"] = "shopping-assistant";
    }
  }
  fixture.manifest.expectedFailures = [];
}

test("unconfirmed or empty run marks required checks inconclusive and fails scenario", () => {
  const { manifest } = loadJsSpanV2Fixture("two-turns");
  const evaluation = evalFixture(
    manifest,
    "two-turns",
    {
      spans: [],
      events: [],
      logs: [],
      checkIns: [],
      rawTexts: [],
      failures: [],
      forwardingErrors: [],
    },
    [],
    { didHappen: false },
  );
  assert.equal(evaluation.passed, false);
  assert.ok(evaluation.inconclusiveChecks.length > 0);
  assert.equal(checkStatus(evaluation, "ai-spans-have-operation").status, "inconclusive");
  assert.equal(checkStatus(evaluation, "turn-is-one-trace").status, "inconclusive");
  assert.equal(checkStatus(evaluation, "app-spans-under-tool").status, "inconclusive");
});

test("a second span for one request fails even beside the original", () => {
  const { manifest, capture, calls } = loadJsSpanV2Fixture("two-turns");
  const model = capture.spans.find(isModelCallSpan)!;
  capture.spans.push({ ...model, span_id: "bbbbcccc11112222" });
  const result = evalFixture(manifest, "two-turns", capture, calls);
  assert.ok(result.unexpectedFailures.includes("one-span-per-model-call"));
});

test("a missing hosted function ID fails the run even when the SDK omission is expected", () => {
  const { manifest, capture, calls } = loadJsSpanV2Fixture("two-turns");
  const stored = new Map(capture.spans.map(span => [
    spanKey(span.trace_id, span.span_id),
    storedSpan({
      ...span.data, id: span.span_id, trace: span.trace_id, parent_span: span.parent_span_id,
      "span.op": span.op, "gen_ai.function_id": isAgentSpan(span) ? "shopping-assistant" : null,
      "gen_ai.input.messages": '[{"role":"user","content":"private example"}]',
    }, span),
  ]));
  capture.spans.push({
    ...capture.spans[0], trace_id: "session-setup", op: "db", data: { "db.system.name": "sqlite" },
  });
  const run = () => {
    const result = evalFixture(manifest, "two-turns", capture, calls, { mode: "live" });
    attachOutcomes(result, manifest, capture.spans, [], stored);
    return result;
  };
  const ok = run();
  assert.equal(ok.passed, true);
  assert.equal(checkStatus(ok, "agents-named").status, "fail");
  assert.equal(checkStatus(ok, "agents-named").hosted?.status, "pass");
  assert.equal(checkStatus(ok, "agent-name-on-children").hosted?.status, "gap");
  assert.equal(checkStatus(ok, "transcript-has-user-message").hosted?.status, "pass");
  assert.doesNotMatch(JSON.stringify([...stored.values()]), /private example/);
  const agent = [...stored.values()].find(isAgentSpan)!;
  agent.data["gen_ai.function_id"] = undefined;
  const broken = run();
  assert.equal(broken.passed, false);
  assert.deepEqual(broken.unexpectedFailures, ["hosted/agents-named"]);
});

test("a Mastra messages wrapper fails the SDK array contract but preserves the hosted user role", () => {
  const { manifest, capture, calls } = loadJsSpanV2Fixture("two-turns");
  const first = capture.spans.filter(isModelCallSpan).sort((a, b) => a.start_timestamp - b.start_timestamp)[0];
  const run = (role: string) => {
    first.data["gen_ai.input.messages"] = JSON.stringify({ messages: [{ role, content: "synthetic prompt" }] });
    const stored = new Map(capture.spans.map(s => [
      spanKey(s.trace_id, s.span_id), storedSpan({ ...s.data, id: s.span_id, trace: s.trace_id }, s),
    ]));
    const evaluation = evalFixture(manifest, "two-turns", capture, calls, { mode: "live" });
    attachOutcomes(evaluation, manifest, capture.spans, [], stored);
    assert.doesNotMatch(JSON.stringify([...stored.values()]), /synthetic prompt/);
    return checkStatus(evaluation, "transcript-has-user-message");
  };
  const wrapped = run("user");
  assert.equal(wrapped.status, "fail");
  assert.equal(wrapped.hosted?.status, "pass");
  assert.equal(run("assistant").hosted?.status, "gap");
});

test("expected failure that now passes yields passed:true and populates unexpectedPasses", () => {
  const fx = loadJsSpanV2Fixture("two-turns");
  for (const s of fx.capture.spans) {
    if (isAgentSpan(s) || isModelCallSpan(s) || isToolSpan(s)) {
      s.data["gen_ai.agent.name"] = "shopping-assistant";
    }
  }
  const res = evalFixture(fx.manifest, "two-turns", fx.capture, fx.calls);
  assert.equal(res.passed, true);
  assert.equal(res.unexpectedPasses.includes("agents-named"), true);
  assert.equal(res.unexpectedPasses.includes("agent-name-on-children"), true);

  assert.deepEqual(recoveredChecks([res]).sort(), ["agent-name-on-children", "agents-named"]);
  const failedCall = loadJsSpanV2Fixture("provider-error");
  const partial = evalFixture(failedCall.manifest, "provider-error", failedCall.capture, failedCall.calls);
  assert.equal(partial.passed, true);
  assert.deepEqual(recoveredChecks([res, partial]), []);

  // expected-failures must NOT exempt inconclusive required checks from failing the scenario.
  const fxInconclusive = loadJsSpanV2Fixture("provider-error");
  const errRoot = fxInconclusive.capture.spans.find((s) => s.op.startsWith("http.server"))!;
  fxInconclusive.capture.spans = fxInconclusive.capture.spans
    .filter((s) => !isAgentSpan(s))
    .map((s) => {
      if (isModelCallSpan(s)) {
        s.parent_span_id = errRoot.span_id;
      }
      return s;
    });
  const resInconclusive = evalFixture(
    fxInconclusive.manifest,
    "provider-error",
    fxInconclusive.capture,
    fxInconclusive.calls,
  );
  assert.equal(checkStatus(resInconclusive, "agents-named").status, "inconclusive");
  assert.equal(resInconclusive.inconclusiveChecks.includes("agents-named"), true);
  assert.equal(resInconclusive.passed, false);
});

test("every shared required check is seen failing on mutated real captures", () => {
  {
    const fx = loadJsSpanV2Fixture("two-turns");
    const agent = fx.capture.spans.find(isAgentSpan)!;
    delete agent.data["gen_ai.operation.name"];
    const res = evalFixture(fx.manifest, "two-turns", fx.capture, fx.calls);
    assert.equal(checkStatus(res, "ai-spans-have-operation").status, "fail");
  }

  {
    const fxMissingProvider = loadJsSpanV2Fixture("two-turns");
    const mc = fxMissingProvider.capture.spans.find(isModelCallSpan)!;
    delete mc.data["gen_ai.provider.name"];
    const res1 = evalFixture(fxMissingProvider.manifest, "two-turns", fxMissingProvider.capture, fxMissingProvider.calls);
    assert.equal(checkStatus(res1, "model-calls-complete").status, "fail");

    const fxZeroTok = loadJsSpanV2Fixture("two-turns");
    const mc2 = fxZeroTok.capture.spans.find(isModelCallSpan)!;
    mc2.data["gen_ai.usage.input_tokens"] = 0;
    const res2 = evalFixture(fxZeroTok.manifest, "two-turns", fxZeroTok.capture, fxZeroTok.calls);
    assert.equal(checkStatus(res2, "model-calls-complete").status, "fail");
  }

  {
    const fxTotal = loadJsSpanV2Fixture("two-turns");
    const mc = fxTotal.capture.spans.find(isModelCallSpan)!;
    mc.data["gen_ai.usage.total_tokens"] = 999999;
    const res1 = evalFixture(fxTotal.manifest, "two-turns", fxTotal.capture, fxTotal.calls);
    assert.equal(checkStatus(res1, "token-math").status, "fail");

    const fxCache = loadJsSpanV2Fixture("two-turns");
    const mc2 = fxCache.capture.spans.find(isModelCallSpan)!;
    mc2.data["gen_ai.usage.cache_read.input_tokens"] = 999999;
    const res2 = evalFixture(fxCache.manifest, "two-turns", fxCache.capture, fxCache.calls);
    assert.equal(checkStatus(res2, "token-math").status, "fail");

    // Embeddings span without output_tokens still validates total_tokens === input_tokens.
    const fxEmbed = loadJsSpanV2Fixture("two-turns");
    const embedSpan = structuredClone(fxEmbed.capture.spans.find(isModelCallSpan)!);
    embedSpan.span_id = "embed00000000001";
    embedSpan.op = "gen_ai.embeddings";
    embedSpan.data["gen_ai.operation.name"] = "embeddings";
    embedSpan.data["gen_ai.usage.input_tokens"] = 10;
    delete embedSpan.data["gen_ai.usage.output_tokens"];
    embedSpan.data["gen_ai.usage.total_tokens"] = 999;
    const resEmbedFail = evalFixture(
      fxEmbed.manifest,
      "two-turns",
      { ...fxEmbed.capture, spans: [...fxEmbed.capture.spans, embedSpan] },
      fxEmbed.calls,
    );
    assert.equal(checkStatus(resEmbedFail, "token-math").status, "fail");
  }

  {
    const fx = loadJsSpanV2Fixture("two-turns");
    const tree = buildSpanTree(fx.capture.spans, [], []);
    const turn1Models = tree.turns[0].spans.filter(isModelCallSpan);
    assert.ok(turn1Models.length >= 2);
    const secondTarget = fx.capture.spans.find((s) => s.span_id === turn1Models[1].span_id)!;
    secondTarget.parent_span_id = turn1Models[0].span_id;
    const res = evalFixture(fx.manifest, "two-turns", fx.capture, fx.calls);
    assert.equal(checkStatus(res, "one-span-per-model-call").status, "fail");
  }

  {
    const fxUnpatched = loadJsSpanV2Fixture("two-turns");
    fxUnpatched.manifest.expectedFailures = [];
    const resReal = evalFixture(fxUnpatched.manifest, "two-turns", fxUnpatched.capture, fxUnpatched.calls);
    assert.equal(resReal.passed, false);
    assert.equal(checkStatus(resReal, "agents-named").status, "fail");

    const fxUndeclared = loadJsSpanV2Fixture("two-turns");
    fxUndeclared.manifest.expectedFailures = [];
    const agent = fxUndeclared.capture.spans.find(isAgentSpan)!;
    agent.data["gen_ai.agent.name"] = "rogue-agent";
    const resUndeclared = evalFixture(fxUndeclared.manifest, "two-turns", fxUndeclared.capture, fxUndeclared.calls);
    assert.equal(checkStatus(resUndeclared, "agents-named").status, "fail");
  }

  {
    const fx = loadJsSpanV2Fixture("two-turns");
    withPatchedAgentNames(fx);
    const mc = fx.capture.spans.find(isModelCallSpan)!;
    mc.data["gen_ai.agent.name"] = "wrong-agent";
    const res = evalFixture(fx.manifest, "two-turns", fx.capture, fx.calls);
    assert.equal(checkStatus(res, "agent-name-on-children").status, "fail");
  }

  {
    const fxNoName = loadJsSpanV2Fixture("two-turns");
    const tool = fxNoName.capture.spans.find(isToolSpan)!;
    delete tool.data["gen_ai.tool.name"];
    const res1 = evalFixture(fxNoName.manifest, "two-turns", fxNoName.capture, fxNoName.calls);
    assert.equal(checkStatus(res1, "tools-under-agent").status, "fail");

    const fxDetached = loadJsSpanV2Fixture("two-turns");
    const tree = buildSpanTree(fxDetached.capture.spans, [], []);
    const turn1 = tree.turns[0];
    const toolSpan = fxDetached.capture.spans.find((s) => s.span_id === turn1.spans.find(isToolSpan)!.span_id)!;
    toolSpan.parent_span_id = turn1.roots[0].span_id;
    const res2 = evalFixture(fxDetached.manifest, "two-turns", fxDetached.capture, fxDetached.calls);
    assert.equal(checkStatus(res2, "tools-under-agent").status, "fail");
  }

  {
    const fxReal = loadJsSpanV2Fixture("tool-failure");
    fxReal.manifest.expectedFailures = [];
    const resReal = evalFixture(fxReal.manifest, "tool-failure", fxReal.capture, fxReal.calls);
    assert.equal(checkStatus(resReal, "failed-tool-is-error").status, "fail");

    const fxOk = loadJsSpanV2Fixture("tool-failure");
    fxOk.manifest.expectedFailures = [];
    for (const s of fxOk.capture.spans.filter(isToolSpan)) {
      s.status = "ok";
    }
    const resOk = evalFixture(fxOk.manifest, "tool-failure", fxOk.capture, fxOk.calls);
    assert.equal(checkStatus(resOk, "failed-tool-is-error").status, "fail");
  }

  {
    const fx = loadJsSpanV2Fixture("two-turns");
    const mc = fx.capture.spans.find(isModelCallSpan)!;
    delete mc.data["gen_ai.conversation.id"];
    const res = evalFixture(fx.manifest, "two-turns", fx.capture, fx.calls);
    assert.equal(checkStatus(res, "conversation-on-ai-spans").status, "fail");
  }

  {
    const fx = loadJsSpanV2Fixture("two-turns");
    const tree = buildSpanTree(fx.capture.spans, [], []);
    assert.equal(tree.turns.length, 3);
    const turn1Conv = tree.turns[0].spans.find(isAgentSpan)!.data["gen_ai.conversation.id"];
    const turn3Ids = new Set(tree.turns[2].spans.map((s) => s.span_id));
    for (const s of fx.capture.spans) {
      if (turn3Ids.has(s.span_id) && s.data["gen_ai.conversation.id"] !== undefined) {
        s.data["gen_ai.conversation.id"] = turn1Conv;
      }
    }
    const res = evalFixture(fx.manifest, "two-turns", fx.capture, fx.calls);
    assert.equal(checkStatus(res, "conversation-boundary").status, "fail");
  }

  {
    const fx = loadJsSpanV2Fixture("two-turns");
    const tree = buildSpanTree(fx.capture.spans, [], []);
    const firstMcId = tree.turns[0].spans.find(isModelCallSpan)!.span_id;
    const target = fx.capture.spans.find((s) => s.span_id === firstMcId)!;
    target.data["gen_ai.input.messages"] = JSON.stringify([{ role: "assistant", content: "hi" }]);
    const res = evalFixture(fx.manifest, "two-turns", fx.capture, fx.calls);
    assert.equal(checkStatus(res, "transcript-has-user-message").status, "fail");
  }

  {
    const fxMissingTurn = loadJsSpanV2Fixture("two-turns");
    const tree = buildSpanTree(fxMissingTurn.capture.spans, [], []);
    const turn3Trace = [...tree.turns[2].traceIds][0];
    fxMissingTurn.capture.spans = fxMissingTurn.capture.spans.filter((s) => s.trace_id !== turn3Trace);
    const res1 = evalFixture(fxMissingTurn.manifest, "two-turns", fxMissingTurn.capture, fxMissingTurn.calls);
    assert.equal(checkStatus(res1, "turn-is-one-trace").status, "fail");

    const fxWrongRoot = loadJsSpanV2Fixture("two-turns");
    const tree2 = buildSpanTree(fxWrongRoot.capture.spans, [], []);
    const rootId = tree2.turns[0].roots[0].span_id;
    fxWrongRoot.capture.spans.find((s) => s.span_id === rootId)!.op = "task";
    const res2 = evalFixture(fxWrongRoot.manifest, "two-turns", fxWrongRoot.capture, fxWrongRoot.calls);
    assert.equal(checkStatus(res2, "turn-is-one-trace").status, "fail");
  }

  {
    const fx = loadJsSpanV2Fixture("tool-failure");
    assert.ok(fx.capture.events.length > 0);
    fx.capture.events[0].trace_id = "0000000000000000000000000000dead";
    const res = evalFixture(fx.manifest, "tool-failure", fx.capture, fx.calls);
    assert.equal(checkStatus(res, "errors-in-turn-trace").status, "fail");
  }
});

test("chat, classifier, and all privacy checks enforce strict pass/fail/inconclusive behavior", () => {
  // chat: app-spans-under-tool
  {
    const fx = loadJsSpanV2Fixture("two-turns");
    const tree = buildSpanTree(fx.capture.spans, [], []);
    const turn1 = tree.turns[0];
    const dbSpanId = turn1.spans.find(isDbSpan)!.span_id;
    const targetDb = fx.capture.spans.find((s) => s.span_id === dbSpanId)!;
    targetDb.parent_span_id = turn1.roots[0].span_id;
    const res = evalFixture(fx.manifest, "two-turns", fx.capture, fx.calls);
    assert.equal(checkStatus(res, "app-spans-under-tool").status, "fail");
  }

  // chat: provider-error-is-issue
  {
    const fxNoErr = loadJsSpanV2Fixture("provider-error");
    fxNoErr.capture.events = [];
    const res1 = evalFixture(fxNoErr.manifest, "provider-error", fxNoErr.capture, fxNoErr.calls);
    assert.equal(checkStatus(res1, "provider-error-is-issue").status, "fail");

    const fxOkModel = loadJsSpanV2Fixture("provider-error");
    for (const s of fxOkModel.capture.spans.filter(isModelCallSpan)) {
      s.status = "ok";
    }
    const res2 = evalFixture(fxOkModel.manifest, "provider-error", fxOkModel.capture, fxOkModel.calls);
    assert.equal(checkStatus(res2, "provider-error-is-issue").status, "fail");
  }

  // shared: logs-delivered
  {
    const fx = loadJsSpanV2Fixture("provider-error");
    fx.capture.logs = [];
    const res = evalFixture(fx.manifest, "provider-error", fx.capture, fx.calls);
    assert.equal(checkStatus(res, "logs-delivered").status, "fail");
  }

  // privacy: content-off-keeps-spans, content-on-elsewhere, seeded-values-absent
  {
    const fxLeak = loadJsSpanV2Fixture("zdr-tenant");
    const mc = fxLeak.capture.spans.find(isModelCallSpan)!;
    mc.data["gen_ai.input.messages"] = JSON.stringify([{ role: "user", content: "leaked" }]);
    const res1 = evalFixture(fxLeak.manifest, "zdr-tenant", fxLeak.capture, fxLeak.calls);
    assert.equal(checkStatus(res1, "content-off-keeps-spans").status, "fail");

    // @sentry/node 10 wrote a tool's input and result under these names, also for opted-out customers.
    const fxOldNames = loadJsSpanV2Fixture("zdr-tenant");
    const customer = loadJsSpanV2Fixture("regular-tenant").capture.spans.find(isToolSpan)!.data;
    Object.assign(fxOldNames.capture.spans.find(isToolSpan)!.data, {
      "gen_ai.tool.input": customer["gen_ai.tool.call.arguments"],
      "gen_ai.tool.output": customer["gen_ai.tool.call.result"],
    });
    const resOldNames = evalFixture(fxOldNames.manifest, "zdr-tenant", fxOldNames.capture, fxOldNames.calls);
    assert.equal(checkStatus(resOldNames, "content-off-keeps-spans").status, "fail");

    const fxNoZdr = loadJsSpanV2Fixture("zdr-tenant");
    for (const call of fxNoZdr.calls) {
      if (call.jsonBody && typeof call.jsonBody.provider === "object" && call.jsonBody.provider !== null) {
        delete (call.jsonBody.provider as Record<string, unknown>).zdr;
      }
    }
    const res2 = evalFixture(fxNoZdr.manifest, "zdr-tenant", fxNoZdr.capture, fxNoZdr.calls);
    assert.equal(checkStatus(res2, "content-off-keeps-spans").status, "fail");

    // Custom manifest key pointing to OpenRouter must still enforce provider.zdr: true.
    const fxCustomKey = loadJsSpanV2Fixture("zdr-tenant");
    fxCustomKey.manifest.upstreams = {
      llm: { name: "llm", env: "MODEL_BASE_URL", url: "https://openrouter.ai/api/v1" },
    };
    for (const call of fxCustomKey.calls) {
      call.upstream = "llm";
      if (call.jsonBody && typeof call.jsonBody.provider === "object" && call.jsonBody.provider !== null) {
        delete (call.jsonBody.provider as Record<string, unknown>).zdr;
      }
    }
    const resCustomZdr = evalFixture(fxCustomKey.manifest, "zdr-tenant", fxCustomKey.capture, fxCustomKey.calls);
    assert.equal(checkStatus(resCustomZdr, "content-off-keeps-spans").status, "fail");

    const fxNoContentOn = loadJsSpanV2Fixture("regular-tenant");
    for (const s of fxNoContentOn.capture.spans) {
      for (const attr of CONTENT_ATTRIBUTES) delete s.data[attr];
    }
    const res3 = evalFixture(fxNoContentOn.manifest, "regular-tenant", fxNoContentOn.capture, fxNoContentOn.calls);
    assert.equal(checkStatus(res3, "content-on-elsewhere").status, "fail");

    const fxSeeded = loadJsSpanV2Fixture("zdr-tenant");
    fxSeeded.capture.rawTexts.push("jane.doe@example.com");
    const res4 = evalFixture(fxSeeded.manifest, "zdr-tenant", fxSeeded.capture, fxSeeded.calls);
    assert.equal(checkStatus(res4, "seeded-values-absent").status, "fail");

    // Python writes non-ASCII as \uXXXX, and an AI attribute is JSON inside the envelope's JSON.
    const fxEscaped = loadJsSpanV2Fixture("zdr-tenant");
    fxEscaped.manifest.privacy = [{ pattern: "per-customer-opt-out", off: "zdr-tenant", seeded: ["+44 20"] }];
    fxEscaped.capture.rawTexts.push(String.raw`{"gen_ai.input.messages":"[{\"content\": \"+44\\u00a020\"}]"}`);
    const resEscaped = evalFixture(fxEscaped.manifest, "zdr-tenant", fxEscaped.capture, fxEscaped.calls);
    assert.equal(checkStatus(resEscaped, "seeded-values-absent").status, "fail");
  }

  // privacy pattern 6: drop-opted-out + unconfirmed off run -> inconclusive
  {
    const fxOffFail = loadJsSpanV2Fixture("regular-tenant");
    fxOffFail.manifest.privacy = [
      { pattern: "drop-opted-out", off: "regular-tenant", on: "zdr-tenant", seeded: ["jane.doe@example.com"] },
    ];
    const resOff = evalFixture(fxOffFail.manifest, "regular-tenant", fxOffFail.capture, fxOffFail.calls);
    assert.equal(checkStatus(resOff, "opted-out-sends-nothing").status, "fail");

    // An opted-out run that sends no spans but an error report still fails: the error can quote the user.
    const fxErrorOnly = loadJsSpanV2Fixture("regular-tenant");
    fxErrorOnly.manifest.privacy = [{ pattern: "drop-opted-out", off: "regular-tenant" }];
    fxErrorOnly.capture.events = [{ exception_values: [{ type: "Error", value: "upstream failed" }], tags: {} }];
    fxErrorOnly.capture.spans = [];
    const resErrorOnly = evalFixture(fxErrorOnly.manifest, "regular-tenant", fxErrorOnly.capture, fxErrorOnly.calls);
    assert.equal(checkStatus(resErrorOnly, "opted-out-sends-nothing").status, "fail");

    const fxUnconfirmedOff = loadJsSpanV2Fixture("zdr-tenant");
    fxUnconfirmedOff.manifest.privacy = [
      { pattern: "drop-opted-out", off: "zdr-tenant", on: "regular-tenant" },
    ];
    const resUnconfirmed = evalFixture(fxUnconfirmedOff.manifest, "zdr-tenant", fxUnconfirmedOff.capture, [], {
      didHappen: false,
    });
    assert.equal(resUnconfirmed.passed, false);
    assert.ok(resUnconfirmed.inconclusiveChecks.length > 0);

    const fxOnEmpty = loadJsSpanV2Fixture("regular-tenant");
    fxOnEmpty.manifest.privacy = [
      { pattern: "drop-opted-out", off: "zdr-tenant", on: "regular-tenant" },
    ];
    fxOnEmpty.capture.spans = [];
    const resOnEmpty = evalFixture(fxOnEmpty.manifest, "regular-tenant", fxOnEmpty.capture, fxOnEmpty.calls);
    assert.equal(checkStatus(resOnEmpty, "opted-in-sends").status, "fail");

    const fxNonPseudo = loadJsSpanV2Fixture("regular-tenant");
    fxNonPseudo.manifest.privacy = [
      { pattern: "drop-opted-out", off: "zdr-tenant", on: "regular-tenant" },
    ];
    const rootSpan = fxNonPseudo.capture.spans.find((s) => s.op.startsWith("http.server"))!;
    rootSpan.data["user.id"] = "plain-user-123";
    const resPseudo = evalFixture(fxNonPseudo.manifest, "regular-tenant", fxNonPseudo.capture, fxNonPseudo.calls);
    assert.equal(checkStatus(resPseudo, "user-id-pseudonymous").status, "fail");
  }

  // privacy pattern 4: scrub-probe breadcrumb leak fails & live without read-back is inconclusive
  {
    const fx = loadJsSpanV2Fixture("regular-tenant");
    withPatchedAgentNames(fx);
    fx.manifest.scenarios["scrub-probe"] = { name: "scrub-probe", run: "", turns: 1 };
    fx.manifest.privacy = [
      { pattern: "pii-redaction", off: "regular-tenant", on: "scrub-probe", seeded: ["jane.doe@example.com"] },
    ];
    const mc = fx.capture.spans.find(isModelCallSpan)!;
    mc.data["gen_ai.input.messages"] = JSON.stringify([{ role: "user", content: "My email is jane.doe@example.com" }]);

    // Seeded email ONLY in AI content fails live run without read-back (inconclusive required check).
    const noReadback = evalFixture(fx.manifest, "scrub-probe", fx.capture, fx.calls, {
      mode: "live",
    });
    assert.equal(checkStatus(noReadback, "seeded-values-absent").status, "pass");
    assert.equal(checkStatus(noReadback, "server-scrubbing").status, "inconclusive");
    assert.equal(noReadback.passed, false);

    // Passing read-back passes; unmasked read-back fails.
    const maskedPass = evalFixture(fx.manifest, "scrub-probe", fx.capture, fx.calls, {
      mode: "live",
      serverScrubReadback: { checked: true, masked: true, detail: "Masked" },
    });
    assert.equal(checkStatus(maskedPass, "server-scrubbing").status, "pass");

    const unmaskedFail = evalFixture(fx.manifest, "scrub-probe", fx.capture, fx.calls, {
      mode: "live",
      serverScrubReadback: { checked: true, masked: false, detail: "Still present" },
    });
    assert.equal(checkStatus(unmaskedFail, "server-scrubbing").status, "fail");

    // Seeded email added to event breadcrumb fails seeded-values-absent even in scrub-probe.
    fx.capture.events.push({
      event_id: "ev-crumb",
      trace_id: mc.trace_id,
      tags: {},
      breadcrumbs: [{ message: "Customer jane.doe@example.com clicked checkout" }],
    });
    const crumbLeak = evalFixture(fx.manifest, "scrub-probe", fx.capture, fx.calls, {
      mode: "live",
      serverScrubReadback: { checked: true, masked: true, detail: "Masked" },
    });
    assert.equal(checkStatus(crumbLeak, "seeded-values-absent").status, "fail");

    // Raw envelope payload: exempt AI span content stripped, while leaked event.request.data fails seeded-values-absent.
    const cleanFromBreadcrumbs = structuredClone(fx.capture);
    cleanFromBreadcrumbs.events = [];
    const spanId = cleanFromBreadcrumbs.spans.find(isModelCallSpan)!.span_id;
    const rawAiOnly = [
      JSON.stringify({ sent_at: "2026-01-01T00:00:00Z" }),
      JSON.stringify({ type: "span" }),
      JSON.stringify({
        items: [
          {
            span_id: spanId,
            trace_id: mc.trace_id,
            attributes: { "gen_ai.operation.name": "chat", "gen_ai.input.messages": "Customer jane.doe@example.com" },
          },
        ],
      }),
    ].join("\n");
    const rawAiAndLeakedEvent = [
      rawAiOnly,
      JSON.stringify({ type: "event" }),
      JSON.stringify({
        event_id: "ev-raw-req",
        trace_id: mc.trace_id,
        request: { data: "email=jane.doe@example.com" },
      }),
    ].join("\n");
    const rawExemptPass = evalFixture(
      fx.manifest,
      "scrub-probe",
      { ...cleanFromBreadcrumbs, rawTexts: [rawAiOnly] },
      fx.calls,
      { mode: "live", serverScrubReadback: { checked: true, masked: true, detail: "Masked" } },
    );
    assert.equal(checkStatus(rawExemptPass, "seeded-values-absent").status, "pass");
    const rawLegacySpanBodyData = [
      JSON.stringify({ sent_at: "2026-01-01T00:00:00Z" }),
      JSON.stringify({ type: "span" }),
      JSON.stringify({
        span_id: spanId,
        trace_id: mc.trace_id,
        op: "gen_ai.chat",
        data: { "gen_ai.operation.name": "chat", "gen_ai.input.messages": "Customer jane.doe@example.com" },
      }),
    ].join("\n");
    const rawLegacyPass = evalFixture(
      fx.manifest,
      "scrub-probe",
      { ...cleanFromBreadcrumbs, rawTexts: [rawLegacySpanBodyData] },
      fx.calls,
      { mode: "live", serverScrubReadback: { checked: true, masked: true, detail: "Masked" } },
    );
    assert.equal(checkStatus(rawLegacyPass, "seeded-values-absent").status, "pass");

    const rawReqFail = evalFixture(
      fx.manifest,
      "scrub-probe",
      { ...cleanFromBreadcrumbs, rawTexts: [rawAiAndLeakedEvent] },
      fx.calls,
      { mode: "live", serverScrubReadback: { checked: true, masked: true, detail: "Masked" } },
    );
    assert.equal(checkStatus(rawReqFail, "seeded-values-absent").status, "fail");
  }

  // privacy patterns 5 & 7: selective redaction keeps ordinary prompts & checks mcp.server/tool results
  {
    const fxMcp = loadJsSpanV2Fixture("regular-tenant");
    withPatchedAgentNames(fxMcp);
    fxMcp.manifest.privacy = [
      { pattern: "secrets-in-mcp-arguments", off: "regular-tenant", on: "zdr-tenant", seeded: ["secret-tok"] },
    ];
    for (const s of fxMcp.capture.spans) {
      delete s.data["gen_ai.tool.call.arguments"];
    }
    // Regular prompt messages stay allowed when tool/mcp arguments are redacted.
    const mcpPass = evalFixture(fxMcp.manifest, "regular-tenant", fxMcp.capture, fxMcp.calls);
    assert.equal(checkStatus(mcpPass, "content-off-keeps-spans").status, "pass");
    const mcpSuccess = () => evalFixture(fxMcp.manifest, "zdr-tenant", fxMcp.capture, fxMcp.calls);
    assert.equal(checkStatus(mcpSuccess(), "content-on-elsewhere").status, "pass");
    const noResults = structuredClone(fxMcp.capture);
    for (const s of noResults.spans) delete s.data["gen_ai.tool.call.result"];
    assert.equal(checkStatus(evalFixture(fxMcp.manifest, "zdr-tenant", noResults, fxMcp.calls), "content-on-elsewhere").status, "fail");

    // Argument leaked on an mcp.server span (not a gen_ai span) must fail!
    const mcpSpan = structuredClone(fxMcp.capture.spans.find(isToolSpan)!);
    mcpSpan.span_id = "deadbeef00001111";
    mcpSpan.op = "mcp.server";
    delete mcpSpan.data["gen_ai.operation.name"];
    mcpSpan.data["mcp.request.argument.token"] = "secret-tok";
    fxMcp.capture.spans.push(mcpSpan);
    const mcpFail = evalFixture(fxMcp.manifest, "regular-tenant", fxMcp.capture, fxMcp.calls);
    assert.equal(checkStatus(mcpFail, "content-off-keeps-spans").status, "fail");
    fxMcp.capture.rawTexts.push('{"breadcrumb":"secret-tok"}');
    assert.equal(checkStatus(mcpSuccess(), "content-off-keeps-spans").status, "fail");
    assert.equal(checkStatus(mcpSuccess(), "seeded-values-absent").status, "fail");

    // Pattern 7: redact-retrieved-records keeps ordinary prompts and fails only when tool results stay.
    const fxRag = loadJsSpanV2Fixture("regular-tenant");
    withPatchedAgentNames(fxRag);
    fxRag.manifest.privacy = [
      { pattern: "redact-retrieved-records", off: "regular-tenant", on: "zdr-tenant" },
    ];
    for (const s of fxRag.capture.spans) {
      delete s.data["gen_ai.tool.call.result"];
      const rawMsgs = s.data["gen_ai.input.messages"];
      if (typeof rawMsgs === "string") {
        try {
          const parsed = JSON.parse(rawMsgs) as unknown;
          if (Array.isArray(parsed)) {
            s.data["gen_ai.input.messages"] = JSON.stringify(
              parsed.filter((m) => !(m && typeof m === "object" && (m as Record<string, unknown>).role === "tool")),
            );
          }
        } catch {
          // ignore non-JSON test fixtures
        }
      }
    }
    const ragPass = evalFixture(fxRag.manifest, "regular-tenant", fxRag.capture, fxRag.calls);
    assert.equal(checkStatus(ragPass, "content-off-keeps-spans").status, "pass");

    fxRag.capture.spans.find(isToolSpan)!.data["gen_ai.tool.call.result"] = "row 1 private SSN";
    const ragFail = evalFixture(fxRag.manifest, "regular-tenant", fxRag.capture, fxRag.calls);
    assert.equal(checkStatus(ragFail, "content-off-keeps-spans").status, "fail");

    // Pattern 7 also fails if unredacted role:"tool" / tool-result remains in gen_ai.input.messages after tool.call.result is stripped.
    delete fxRag.capture.spans.find(isToolSpan)!.data["gen_ai.tool.call.result"];
    fxRag.capture.spans.find(isModelCallSpan)!.data["gen_ai.input.messages"] = JSON.stringify([
      { role: "tool", content: [{ type: "tool-result", toolName: "lookupCustomer", result: { ssn: "123-45-6789" } }] },
    ]);
    const msgToolResultFail = evalFixture(fxRag.manifest, "regular-tenant", fxRag.capture, fxRag.calls);
    assert.equal(checkStatus(msgToolResultFail, "content-off-keeps-spans").status, "fail");

    // Documented sentry-conventions `parts` with unredacted `tool_call_response` fails Pattern 7 and passes when redacted.
    fxRag.capture.spans.find(isModelCallSpan)!.data["gen_ai.input.messages"] = JSON.stringify([
      {
        role: "tool",
        parts: [{ type: "tool_call_response", id: "call_1", response: { email: "jane@example.com", ssn: "123-45-6789" } }],
      },
    ]);
    const partsLeakFail = evalFixture(fxRag.manifest, "regular-tenant", fxRag.capture, fxRag.calls);
    assert.equal(checkStatus(partsLeakFail, "content-off-keeps-spans").status, "fail");

    fxRag.capture.spans.find(isModelCallSpan)!.data["gen_ai.input.messages"] = JSON.stringify([
      { role: "user", parts: [{ type: "text", content: "Find me a hoodie" }] },
      {
        role: "tool",
        parts: [{ type: "tool_call_response", id: "call_1", response: "[REDACTED]" }],
      },
    ]);
    const partsRedactedPass = evalFixture(fxRag.manifest, "regular-tenant", fxRag.capture, fxRag.calls);
    assert.equal(checkStatus(partsRedactedPass, "content-off-keeps-spans").status, "pass");

    // Sibling PII key next to `value: null` must fail Pattern 7.
    fxRag.capture.spans.find(isModelCallSpan)!.data["gen_ai.input.messages"] = JSON.stringify([
      {
        role: "tool",
        parts: [{ type: "tool_call_response", id: "call_1", response: { value: null, email: "test@example.com" } }],
      },
    ]);
    const siblingLeakFail = evalFixture(fxRag.manifest, "regular-tenant", fxRag.capture, fxRag.calls);
    assert.equal(checkStatus(siblingLeakFail, "content-off-keeps-spans").status, "fail");

    // Wiping user questions alone (keeping answers) and wiping assistant answers alone (keeping questions) both fail Pattern 7.
    const noQuestionSpans = structuredClone(fxRag.capture.spans).map((s) => {
      if (s.data["gen_ai.input.messages"] !== undefined) {
        s.data["gen_ai.input.messages"] = JSON.stringify([
          { role: "tool", parts: [{ type: "tool_call_response", id: "call_1", response: "[REDACTED]" }] },
        ]);
      }
      return s;
    });
    assert.equal(
      checkStatus(
        evalFixture(fxRag.manifest, "regular-tenant", { ...fxRag.capture, spans: noQuestionSpans }, fxRag.calls),
        "content-off-keeps-spans",
      ).status,
      "fail",
    );

    const noAnswerSpans = structuredClone(fxRag.capture.spans).map((s) => {
      if (s.data["gen_ai.input.messages"] !== undefined) {
        s.data["gen_ai.input.messages"] = JSON.stringify([
          { role: "user", parts: [{ type: "text", content: "Find me a hoodie" }] },
        ]);
      }
      if (s.data["gen_ai.output.messages"] !== undefined) {
        s.data["gen_ai.output.messages"] = JSON.stringify([{ role: "assistant", parts: [] }]);
      }
      return s;
    });
    assert.equal(
      checkStatus(
        evalFixture(fxRag.manifest, "regular-tenant", { ...fxRag.capture, spans: noAnswerSpans }, fxRag.calls),
        "content-off-keeps-spans",
      ).status,
      "fail",
    );
  }

  // classifier: decision-content rejects garbage, invalid option, and out-of-range confidence
  {
    const base = loadJsSpanV2Fixture("regular-tenant");
    withPatchedAgentNames(base);
    const decideTemplate = structuredClone(base.capture.spans.find(isModelCallSpan)!);
    decideTemplate.op = "gen_ai.decide";
    decideTemplate.data["gen_ai.operation.name"] = "decide";

    const classifierManifest: ExampleManifest = {
      ...base.manifest,
      row: "classifier",
      scenarios: {
        route: { name: "route", run: "", turns: 1 },
        "out-of-scope": { name: "out-of-scope", run: "", turns: 1 },
        "provider-error": { name: "provider-error", run: "", turns: 1, modes: ["emulated"] },
      },
      privacy: [],
      expectedFailures: [],
    };

    const validDecide = structuredClone(decideTemplate);
    validDecide.data["gen_ai.input.messages"] = JSON.stringify({
      questions: [{ id: "dept", choices: ["billing", "support"] }],
    });
    validDecide.data["gen_ai.output.messages"] = JSON.stringify({
      answers: [{ id: "dept", answer: "billing", confidence: 0.92 }],
    });
    const validRes = evalFixture(
      classifierManifest,
      "route",
      { ...base.capture, spans: [...base.capture.spans, validDecide] },
      base.calls,
    );
    assert.equal(checkStatus(validRes, "decision-content").status, "pass");

    const garbageDecide = structuredClone(decideTemplate);
    garbageDecide.data["gen_ai.input.messages"] = "garbage";
    garbageDecide.data["gen_ai.output.messages"] = "garbage";
    const garbageRes = evalFixture(
      classifierManifest,
      "route",
      { ...base.capture, spans: [...base.capture.spans, garbageDecide] },
      base.calls,
    );
    assert.equal(checkStatus(garbageRes, "decision-content").status, "fail");

    const badOptionDecide = structuredClone(validDecide);
    badOptionDecide.data["gen_ai.output.messages"] = JSON.stringify({
      answers: [{ id: "dept", answer: "sales", confidence: 0.5 }],
    });
    const badOptionRes = evalFixture(
      classifierManifest,
      "route",
      { ...base.capture, spans: [...base.capture.spans, badOptionDecide] },
      base.calls,
    );
    assert.equal(checkStatus(badOptionRes, "decision-content").status, "fail");

    const badConfDecide = structuredClone(validDecide);
    badConfDecide.data["gen_ai.output.messages"] = JSON.stringify({
      answers: [{ id: "dept", answer: "billing", confidence: 1.5 }],
    });
    const badConfRes = evalFixture(
      classifierManifest,
      "route",
      { ...base.capture, spans: [...base.capture.spans, badConfDecide] },
      base.calls,
    );
    assert.equal(checkStatus(badConfRes, "decision-content").status, "fail");

    const missingConfDecide = structuredClone(validDecide);
    missingConfDecide.data["gen_ai.output.messages"] = JSON.stringify({
      answers: [{ id: "dept", answer: "billing" }],
    });
    const missingConfRes = evalFixture(
      classifierManifest,
      "route",
      { ...base.capture, spans: [...base.capture.spans, missingConfDecide] },
      base.calls,
    );
    assert.equal(checkStatus(missingConfRes, "decision-content").status, "fail");

    // Documented sentry-conventions keyed decide format (criteria, noul, choice, confidence)
    const keyedPassDecide = structuredClone(decideTemplate);
    keyedPassDecide.data["gen_ai.input.messages"] = JSON.stringify([
      {
        state: "routing",
        questions: {
          dept: { type: "choice", criteria: { billing: "Billing", support: "Support" } },
          safe: { type: "noul" },
        },
      },
    ]);
    keyedPassDecide.data["gen_ai.output.messages"] = JSON.stringify([
      { answers: { dept: { choice: "billing", confidence: 0.9 }, safe: { noul: 0.95 } } },
    ]);
    const keyedPassRes = evalFixture(
      classifierManifest,
      "route",
      { ...base.capture, spans: [...base.capture.spans, keyedPassDecide] },
      base.calls,
    );
    assert.equal(checkStatus(keyedPassRes, "decision-content").status, "pass");

    const keyedBadChoiceDecide = structuredClone(keyedPassDecide);
    keyedBadChoiceDecide.data["gen_ai.output.messages"] = JSON.stringify([
      { answers: { dept: { choice: "sales", confidence: 0.9 }, safe: { noul: 0.95 } } },
    ]);
    const keyedBadRes = evalFixture(
      classifierManifest,
      "route",
      { ...base.capture, spans: [...base.capture.spans, keyedBadChoiceDecide] },
      base.calls,
    );
    assert.equal(checkStatus(keyedBadRes, "decision-content").status, "fail");

    // Single-question role/content array and bare single question/answer object (without `type`) both pass decision-content.
    const singleArrayRoleDecide = structuredClone(decideTemplate);
    singleArrayRoleDecide.data["gen_ai.input.messages"] = JSON.stringify([
      { role: "user", content: JSON.stringify([{ id: "dept", choices: ["billing", "support"] }]) },
    ]);
    singleArrayRoleDecide.data["gen_ai.output.messages"] = JSON.stringify([
      { role: "assistant", content: JSON.stringify([{ id: "dept", choice: "billing", confidence: 0.91 }]) },
    ]);
    assert.equal(
      checkStatus(
        evalFixture(classifierManifest, "route", { ...base.capture, spans: [...base.capture.spans, singleArrayRoleDecide] }, base.calls),
        "decision-content",
      ).status,
      "pass",
    );

    const bareSingleRoleDecide = structuredClone(decideTemplate);
    bareSingleRoleDecide.data["gen_ai.input.messages"] = JSON.stringify([
      { role: "user", content: JSON.stringify({ id: "dept", choices: ["billing", "support"] }) },
    ]);
    bareSingleRoleDecide.data["gen_ai.output.messages"] = JSON.stringify([
      { role: "assistant", content: JSON.stringify({ id: "dept", choice: "billing", confidence: 0.88 }) },
    ]);
    assert.equal(
      checkStatus(
        evalFixture(classifierManifest, "route", { ...base.capture, spans: [...base.capture.spans, bareSingleRoleDecide] }, base.calls),
        "decision-content",
      ).status,
      "pass",
    );

    // Array decide payload with keyed questions must fail when one question's id is missing from keyed answers instead of reusing another question's slot.
    const missingKeyArrayDecide = structuredClone(decideTemplate);
    missingKeyArrayDecide.data["gen_ai.input.messages"] = JSON.stringify({
      questions: [
        { id: "a", choices: ["x", "y"] },
        { id: "b", choices: ["x", "y"] },
      ],
    });
    missingKeyArrayDecide.data["gen_ai.output.messages"] = JSON.stringify({
      answers: [
        { id: "b", answer: "x", confidence: 0.9 },
        { id: "b", answer: "y", confidence: 0.9 },
      ],
    });
    assert.equal(
      checkStatus(
        evalFixture(classifierManifest, "route", { ...base.capture, spans: [...base.capture.spans, missingKeyArrayDecide] }, base.calls),
        "decision-content",
      ).status,
      "fail",
    );
  }
});

test("coding-factory rejects unchanged storefront captures and enforces factory.delivery_id, ticket key, and restart writes", () => {
  const base = loadJsSpanV2Fixture("two-turns");
  withPatchedAgentNames(base);
  const fullTree = buildSpanTree(base.capture.spans, [], []);
  const turn1 = fullTree.turns[0];

  const factoryManifest: ExampleManifest = {
    ...base.manifest,
    row: "coding-factory",
    agents: ["fixer"],
    entry: "webhook",
    scenarios: {
      ticket: { name: "ticket", run: "", turns: 1 },
      "ticket-restart": { name: "ticket-restart", run: "", turns: 1 },
      stuck: { name: "stuck", run: "", turns: 1 },
    },
    privacy: [],
    expectedFailures: [],
  };

  // 1. Unchanged ordinary storefront capture (1 trace, chat-a-* session, no factory.delivery_id, no fixer) must FAIL all 3!
  const storefrontTurn = turn1.spans.map((s) => structuredClone(s));
  const storefrontAsTicket = evalFixture(
    factoryManifest,
    "ticket",
    { spans: storefrontTurn, events: [], logs: [], checkIns: [], rawTexts: [], failures: [], forwardingErrors: [] },
    base.calls.slice(0, 2),
  );
  assert.equal(checkStatus(storefrontAsTicket, "turn-is-one-trace").status, "fail");
  assert.equal(checkStatus(storefrontAsTicket, "conversation-is-ticket").status, "fail");

  const storefrontAsRestart = evalFixture(
    factoryManifest,
    "ticket-restart",
    { spans: storefrontTurn, events: [], logs: [], checkIns: [], rawTexts: [], failures: [], forwardingErrors: [] },
    base.calls.slice(0, 2),
  );
  assert.equal(checkStatus(storefrontAsRestart, "restart-no-repeat").status, "fail");

  // 2. Valid coding-factory split: non-AI webhook root + separate fixer agent trace joined by factory.delivery_id.
  const webhookRoot = structuredClone(turn1.roots[0]);
  webhookRoot.parent_span_id = undefined;
  webhookRoot.data["factory.delivery_id"] = "deliv-wave0-1";

  const agentTraceId = "ffffffffffffffffffffffffffffffff";
  const agentRoot = turn1.spans.find(isAgentSpan)!;
  const agentSubtreeIds = new Set<string>([agentRoot.span_id]);
  let added = true;
  while (added) {
    added = false;
    for (const s of turn1.spans) {
      if (s.parent_span_id && agentSubtreeIds.has(s.parent_span_id) && !agentSubtreeIds.has(s.span_id)) {
        agentSubtreeIds.add(s.span_id);
        added = true;
      }
    }
  }

  // A run continues the trace of the Durable Object alarm that submitted it.
  const alarmRoot = structuredClone(turn1.roots[0]);
  Object.assign(alarmRoot, { trace_id: agentTraceId, span_id: "aaaaaaaaaaaaaaaa", parent_span_id: undefined, op: "function", name: "alarm" });

  const agentSpans = turn1.spans
    .filter((s) => agentSubtreeIds.has(s.span_id))
    .map((s) => {
      const cloned = structuredClone(s);
      cloned.trace_id = agentTraceId;
      if (cloned.span_id === agentRoot.span_id) {
        cloned.parent_span_id = alarmRoot.span_id;
        cloned.data["factory.delivery_id"] = "deliv-wave0-1";
        cloned.data["factory.resumed"] = true;
      }
      if (cloned.data["gen_ai.agent.name"] !== undefined) {
        cloned.data["gen_ai.agent.name"] = "fixer";
      }
      if (cloned.data["gen_ai.conversation.id"] !== undefined) {
        cloned.data["gen_ai.conversation.id"] = "TICKET-42";
      }
      return cloned;
    });

  const combinedSpans = [webhookRoot, alarmRoot, ...agentSpans];
  const githubWriteCall = {
    seq: 10,
    time: new Date().toISOString(),
    upstream: "github",
    method: "POST",
    path: "/repos/acme/app/pulls",
    targetUrl: "http://127.0.0.1/repos/acme/app/pulls",
    headers: {},
    rawBody: '{"title":"Fix TICKET-42"}',
    status: 201,
    costUsd: 0,
  };
  const gitPushCall = {
    seq: 11,
    time: new Date().toISOString(),
    upstream: "github",
    method: "POST",
    path: "/acme/app.git/git-receive-pack",
    targetUrl: "http://127.0.0.1/acme/app.git/git-receive-pack",
    headers: {},
    rawBody: "pack-bytes",
    status: 200,
    costUsd: 0,
  };
  const sentryNoteCall = {
    seq: 12,
    time: new Date().toISOString(),
    upstream: "sentry",
    method: "POST",
    path: "/api/0/issues/1/comments/",
    targetUrl: "http://127.0.0.1/api/0/issues/1/comments/",
    headers: {},
    rawBody: '{"text":"PR opened"}',
    status: 201,
    costUsd: 0,
  };

  const passEval = evalFixture(
    factoryManifest,
    "ticket-restart",
    {
      spans: combinedSpans,
      events: [{ event_id: "err-webhook", trace_id: webhookRoot.trace_id, tags: { "gen_ai.conversation.id": "TICKET-42" } }],
      logs: [],
      checkIns: [],
      rawTexts: [],
      failures: [],
      forwardingErrors: [],
    },
    [...base.calls.slice(0, 2), githubWriteCall, gitPushCall, sentryNoteCall],
  );
  assert.equal(checkStatus(passEval, "turn-is-one-trace").status, "pass");
  assert.equal(checkStatus(passEval, "conversation-is-ticket").status, "pass");
  assert.equal(checkStatus(passEval, "restart-no-repeat").status, "pass");
  assert.equal(checkStatus(passEval, "errors-in-turn-trace").status, "pass");

  // A second run under the webhook fails even while another run sits under its alarm.
  const webhookRun = { ...structuredClone(agentSpans.find((s) => s.span_id === agentRoot.span_id)!), trace_id: webhookRoot.trace_id, span_id: "bbbbbbbbbbbbbbbb", parent_span_id: webhookRoot.span_id };
  const misplacedRun = evalFixture(
    factoryManifest,
    "ticket-restart",
    { spans: [...combinedSpans, webhookRun], events: [], logs: [], checkIns: [], rawTexts: [], failures: [], forwardingErrors: [] },
    [...base.calls.slice(0, 2), githubWriteCall, gitPushCall, sentryNoteCall],
  );
  assert.equal(checkStatus(misplacedRun, "turn-is-one-trace").status, "fail");

  // Mutate 1: duplicate PR creation in ticket-restart -> restart-no-repeat fails.
  const dupPrEval = evalFixture(
    factoryManifest,
    "ticket-restart",
    { spans: combinedSpans, events: [], logs: [], checkIns: [], rawTexts: [], failures: [], forwardingErrors: [] },
    [...base.calls.slice(0, 2), githubWriteCall, { ...githubWriteCall, seq: 13 }, gitPushCall, sentryNoteCall],
  );
  assert.equal(checkStatus(dupPrEval, "restart-no-repeat").status, "fail");

  // A repeated identical issue claim is safe to repeat and must not fail restart-no-repeat.
  const claimCall = { ...sentryNoteCall, seq: 20, method: "PUT", path: "/api/0/issues/42/", rawBody: '{"assignedTo":"team:factory"}' };
  const repeatedClaimEval = evalFixture(
    factoryManifest,
    "ticket-restart",
    { spans: combinedSpans, events: [], logs: [], checkIns: [], rawTexts: [], failures: [], forwardingErrors: [] },
    [...base.calls.slice(0, 2), claimCall, { ...claimCall, seq: 21 }, githubWriteCall, gitPushCall, sentryNoteCall],
  );
  assert.equal(checkStatus(repeatedClaimEval, "restart-no-repeat").status, "pass");

  // Mutate 1b: factory.resumed=true with zero emulator writes must FAIL restart-no-repeat (no resumed bypass).
  const zeroWritesRestart = evalFixture(
    factoryManifest,
    "ticket-restart",
    { spans: combinedSpans, events: [], logs: [], checkIns: [], rawTexts: [], failures: [], forwardingErrors: [] },
    base.calls.slice(0, 2),
  );
  assert.equal(checkStatus(zeroWritesRestart, "restart-no-repeat").status, "fail");

  // Mutate 1b-2: failed HTTP 500 push, extra push for 1 round, and extra note for 1 command each FAIL restart-no-repeat.
  const failedPushEval = evalFixture(
    factoryManifest,
    "ticket-restart",
    { spans: combinedSpans, events: [], logs: [], checkIns: [], rawTexts: [], failures: [], forwardingErrors: [] },
    [...base.calls.slice(0, 2), githubWriteCall, { ...gitPushCall, status: 500 }, sentryNoteCall],
  );
  assert.equal(checkStatus(failedPushEval, "restart-no-repeat").status, "fail");

  const extraPushEval = evalFixture(
    factoryManifest,
    "ticket-restart",
    { spans: combinedSpans, events: [], logs: [], checkIns: [], rawTexts: [], failures: [], forwardingErrors: [] },
    [
      ...base.calls.slice(0, 2),
      githubWriteCall,
      gitPushCall,
      { ...gitPushCall, seq: 14, rawBody: "round-2-pack" },
      sentryNoteCall,
    ],
  );
  assert.equal(checkStatus(extraPushEval, "restart-no-repeat").status, "fail");

  const extraNoteEval = evalFixture(
    factoryManifest,
    "ticket-restart",
    { spans: combinedSpans, events: [], logs: [], checkIns: [], rawTexts: [], failures: [], forwardingErrors: [] },
    [
      ...base.calls.slice(0, 2),
      githubWriteCall,
      gitPushCall,
      sentryNoteCall,
      { ...sentryNoteCall, seq: 15, rawBody: '{"text":"second note"}' },
    ],
  );
  assert.equal(checkStatus(extraNoteEval, "restart-no-repeat").status, "fail");

  // GitHub issue comment or non-note Sentry POST cannot substitute for a Sentry issue note.
  const ghCommentSubstitute = evalFixture(
    factoryManifest,
    "ticket-restart",
    { spans: combinedSpans, events: [], logs: [], checkIns: [], rawTexts: [], failures: [], forwardingErrors: [] },
    [
      ...base.calls.slice(0, 2),
      githubWriteCall,
      gitPushCall,
      { ...githubWriteCall, seq: 16, path: "/repos/acme/app/issues/1/comments", rawBody: '{"body":"fake note"}' },
    ],
  );
  assert.equal(checkStatus(ghCommentSubstitute, "restart-no-repeat").status, "fail");

  const nonNoteSentryPost = evalFixture(
    factoryManifest,
    "ticket-restart",
    { spans: combinedSpans, events: [], logs: [], checkIns: [], rawTexts: [], failures: [], forwardingErrors: [] },
    [
      ...base.calls.slice(0, 2),
      githubWriteCall,
      gitPushCall,
      { ...sentryNoteCall, seq: 17, path: "/api/0/organizations/acme/monitors/", rawBody: '{"name":"ping"}' },
    ],
  );
  assert.equal(checkStatus(nonNoteSentryPost, "restart-no-repeat").status, "fail");

  // Unpublished Git commit object alone is not a push; commit + branch ref update + PR + note passes.
  const commitObjCall = { ...githubWriteCall, seq: 18, path: "/repos/acme/app/git/commits", rawBody: '{"message":"wip"}' };
  const refUpdateCall = {
    ...githubWriteCall,
    seq: 19,
    method: "PATCH",
    path: "/repos/acme/app/git/refs/heads/fix",
    rawBody: '{"sha":"abc"}',
  };
  const unpublishedCommitFail = evalFixture(
    factoryManifest,
    "ticket-restart",
    { spans: combinedSpans, events: [], logs: [], checkIns: [], rawTexts: [], failures: [], forwardingErrors: [] },
    [...base.calls.slice(0, 2), githubWriteCall, commitObjCall, sentryNoteCall],
  );
  assert.equal(checkStatus(unpublishedCommitFail, "restart-no-repeat").status, "fail");

  const commitPlusRefPass = evalFixture(
    factoryManifest,
    "ticket-restart",
    { spans: combinedSpans, events: [], logs: [], checkIns: [], rawTexts: [], failures: [], forwardingErrors: [] },
    [...base.calls.slice(0, 2), githubWriteCall, commitObjCall, refUpdateCall, sentryNoteCall],
  );
  assert.equal(checkStatus(commitPlusRefPass, "restart-no-repeat").status, "pass");

  // Two distinct rounds + one command matches 2 pushes + 1 PR + 1 note.
  const twoRoundSpans = structuredClone(combinedSpans);
  twoRoundSpans[1].data["factory.round"] = 1;
  twoRoundSpans[1].data["factory.command_id"] = "cmd-1";
  twoRoundSpans[2].data["factory.round"] = 2;
  const twoRoundPass = evalFixture(
    factoryManifest,
    "ticket-restart",
    { spans: twoRoundSpans, events: [], logs: [], checkIns: [], rawTexts: [], failures: [], forwardingErrors: [] },
    [
      ...base.calls.slice(0, 2),
      githubWriteCall,
      gitPushCall,
      { ...gitPushCall, seq: 14, rawBody: "round-2-pack" },
      sentryNoteCall,
    ],
  );
  assert.equal(checkStatus(twoRoundPass, "restart-no-repeat").status, "pass");

  // Mutate 1c: optional source prefix on ticket id (`linear:ENG-12`) passes conversation-is-ticket.
  const linearSpans = structuredClone(combinedSpans).map((s) => {
    if (s.data["gen_ai.conversation.id"] !== undefined) {
      s.data["gen_ai.conversation.id"] = "linear:ENG-12";
    }
    return s;
  });
  const linearTicket = evalFixture(
    factoryManifest,
    "ticket",
    { spans: linearSpans, events: [], logs: [], checkIns: [], rawTexts: [], failures: [], forwardingErrors: [] },
    base.calls.slice(0, 2),
  );
  assert.equal(checkStatus(linearTicket, "conversation-is-ticket").status, "pass");

  // Mutate 1c-2: lowercase attempt-style id (`attempt-1`) must FAIL conversation-is-ticket.
  const attemptSpans = structuredClone(combinedSpans).map((s) => {
    if (s.data["gen_ai.conversation.id"] !== undefined) {
      s.data["gen_ai.conversation.id"] = "attempt-1";
    }
    return s;
  });
  const attemptTicketFail = evalFixture(
    factoryManifest,
    "ticket",
    { spans: attemptSpans, events: [], logs: [], checkIns: [], rawTexts: [], failures: [], forwardingErrors: [] },
    base.calls.slice(0, 2),
  );
  assert.equal(checkStatus(attemptTicketFail, "conversation-is-ticket").status, "fail");

  // Mutate 1d: multi-root agent trace (2 unparented roots inside agentTraceId) fails turn-is-one-trace.
  const secondAgentRoot = structuredClone(agentSpans.find(isAgentSpan)!);
  secondAgentRoot.span_id = "eeeeeeeeeeeeeeee";
  secondAgentRoot.parent_span_id = undefined;
  secondAgentRoot.data["factory.delivery_id"] = "deliv-wave0-1";
  const multiRootFail = evalFixture(
    factoryManifest,
    "ticket",
    {
      spans: [...combinedSpans, secondAgentRoot],
      events: [],
      logs: [],
      checkIns: [],
      rawTexts: [],
      failures: [],
      forwardingErrors: [],
    },
    base.calls.slice(0, 2),
  );
  assert.equal(checkStatus(multiRootFail, "turn-is-one-trace").status, "fail");

  // Mutate 2: break factory.delivery_id join -> turn-is-one-trace fails.
  const brokenJoin = structuredClone(combinedSpans);
  brokenJoin.find(isAgentSpan)!.data["factory.delivery_id"] = "deliv-mismatch";
  const failJoin = evalFixture(
    factoryManifest,
    "ticket",
    { spans: brokenJoin, events: [], logs: [], checkIns: [], rawTexts: [], failures: [], forwardingErrors: [] },
    base.calls.slice(0, 2),
  );
  assert.equal(checkStatus(failJoin, "turn-is-one-trace").status, "fail");

  // Mutate 3: mismatch conversation id -> conversation-is-ticket fails.
  const brokenTicket = structuredClone(combinedSpans);
  brokenTicket.find(isModelCallSpan)!.data["gen_ai.conversation.id"] = "TICKET-OTHER";
  const failTicket = evalFixture(
    factoryManifest,
    "ticket",
    { spans: brokenTicket, events: [], logs: [], checkIns: [], rawTexts: [], failures: [], forwardingErrors: [] },
    base.calls.slice(0, 2),
  );
  assert.equal(checkStatus(failTicket, "conversation-is-ticket").status, "fail");

  // Mutate 4: error status in stuck -> stuck-not-error fails.
  const errStuckSpans = structuredClone(combinedSpans);
  errStuckSpans.find(isAgentSpan)!.status = "error";
  const failStuck = evalFixture(
    factoryManifest,
    "stuck",
    { spans: errStuckSpans, events: [], logs: [], checkIns: [], rawTexts: [], failures: [], forwardingErrors: [] },
    base.calls.slice(0, 2),
  );
  assert.equal(checkStatus(failStuck, "stuck-not-error").status, "fail");
});

test("remaining required row checks across multi-agent, background, channel-bot, rag, mcp, and classifier fail on invalid captures", () => {
  const base = loadJsSpanV2Fixture("two-turns");
  withPatchedAgentNames(base);
  const turn1 = buildSpanTree(base.capture.spans, [], []).turns[0];
  const emptyExtras = { events: [], logs: [], checkIns: [], rawTexts: [], failures: [], forwardingErrors: [] };

  // 1. multi-agent: distinct-agent-names, subagent-nested, handoff-order, subagent-conversation, cross-process-link
  {
    const multiManifest: ExampleManifest = {
      ...base.manifest,
      row: "multi-agent",
      agents: ["orchestrator", "researcher"],
      scenarios: { handoff: { name: "handoff", run: "", turns: 1 } },
      privacy: [],
      expectedFailures: [],
    };
    const root1 = structuredClone(turn1.roots[0]);
    const agent1 = structuredClone(turn1.spans.find(isAgentSpan)!);
    const model1 = structuredClone(turn1.spans.find(isModelCallSpan)!);
    model1.parent_span_id = agent1.span_id;
    model1.start_timestamp = agent1.start_timestamp + 0.05;
    model1.timestamp = agent1.start_timestamp + 0.5;
    agent1.timestamp = agent1.start_timestamp + 0.6;
    agent1.data["gen_ai.agent.name"] = "orchestrator";
    model1.data["gen_ai.agent.name"] = "orchestrator";

    const agent2 = structuredClone(agent1);
    agent2.span_id = "2222222222222222";
    agent2.parent_span_id = root1.span_id; // sibling of agent1, not nested
    agent2.start_timestamp = model1.start_timestamp + 0.1; // starts BEFORE model1 ends
    agent2.timestamp = model1.timestamp + 0.3;
    agent2.data["gen_ai.agent.name"] = "orchestrator"; // duplicate agent name

    const badMulti = evalFixture(
      multiManifest,
      "handoff",
      { spans: [root1, agent1, model1, agent2], ...emptyExtras },
      base.calls.slice(0, 1),
    );
    assert.equal(checkStatus(badMulti, "distinct-agent-names").status, "fail");
    assert.equal(checkStatus(badMulti, "subagent-nested").status, "fail");
    assert.equal(checkStatus(badMulti, "handoff-order").status, "fail");

    // Valid sequential P7 sibling handoff topology skips subagent-nested and passes handoff-order.
    const handoffLead = structuredClone(agent1);
    handoffLead.parent_span_id = root1.span_id;
    const handoffAgent = structuredClone(handoffLead);
    handoffAgent.span_id = "2222222222222223";
    handoffAgent.start_timestamp = handoffLead.timestamp + 0.05;
    handoffAgent.timestamp = handoffLead.timestamp + 0.35;
    handoffAgent.data["gen_ai.agent.name"] = "researcher";
    const handoffModel = structuredClone(model1);
    handoffModel.span_id = "2222222222222224";
    handoffModel.parent_span_id = handoffAgent.span_id;
    handoffModel.start_timestamp = handoffAgent.start_timestamp + 0.02;
    handoffModel.timestamp = handoffAgent.timestamp - 0.02;
    handoffModel.data["gen_ai.agent.name"] = "researcher";
    const p7Handoff = evalFixture(
      multiManifest,
      "handoff",
      { spans: [root1, handoffLead, model1, handoffAgent, handoffModel], ...emptyExtras },
      base.calls.slice(0, 1),
    );
    assert.equal(checkStatus(p7Handoff, "subagent-nested").status, "skipped");
    assert.equal(checkStatus(p7Handoff, "handoff-order").status, "pass");

    // Overlapping P7 sibling handoff after source's last model call (before source agent ends) still skips subagent-nested.
    const overlappingTarget = structuredClone(handoffAgent);
    overlappingTarget.span_id = "2222222222222225";
    overlappingTarget.start_timestamp = model1.timestamp + 0.02;
    overlappingTarget.timestamp = handoffLead.timestamp + 0.35;
    const overlappingModel = structuredClone(handoffModel);
    overlappingModel.span_id = "2222222222222226";
    overlappingModel.parent_span_id = overlappingTarget.span_id;
    overlappingModel.start_timestamp = overlappingTarget.start_timestamp + 0.02;
    overlappingModel.timestamp = overlappingTarget.timestamp - 0.02;
    const p7Overlapping = evalFixture(
      multiManifest,
      "handoff",
      { spans: [root1, handoffLead, model1, overlappingTarget, overlappingModel], ...emptyExtras },
      base.calls.slice(0, 1),
    );
    assert.equal(checkStatus(p7Overlapping, "subagent-nested").status, "skipped");
    assert.equal(checkStatus(p7Overlapping, "handoff-order").status, "pass");

    // Sibling handoff without descendant model calls on source agent must not false-pass.
    const p7MissingSourceModel = evalFixture(
      multiManifest,
      "handoff",
      { spans: [root1, handoffLead, handoffAgent, handoffModel], ...emptyExtras },
      base.calls.slice(0, 1),
    );
    assert.equal(checkStatus(p7MissingSourceModel, "handoff-order").status, "inconclusive");
    assert.equal(checkStatus(p7MissingSourceModel, "subagent-nested").status, "fail");
    assert.equal(p7MissingSourceModel.passed, false);

    // Nested subagent with mismatched gen_ai.conversation.id fails subagent-conversation.
    const nestedBadConv = structuredClone(agent2);
    nestedBadConv.parent_span_id = agent1.span_id;
    nestedBadConv.data["gen_ai.agent.name"] = "researcher";
    nestedBadConv.data["gen_ai.conversation.id"] = "conv-mismatch";
    const subConvFail = evalFixture(
      multiManifest,
      "handoff",
      { spans: [root1, agent1, model1, nestedBadConv], ...emptyExtras },
      base.calls.slice(0, 1),
    );
    assert.equal(checkStatus(subConvFail, "subagent-conversation").status, "fail");
    // Orchestrator conversation-boundary must ignore nested subagent's gen_ai.conversation.id.
    assert.equal(checkStatus(subConvFail, "conversation-boundary").status, "pass");

    // Partial nesting (one nested worker + one sibling root worker) must fail subagent-nested.
    const nestedWorker = structuredClone(handoffAgent);
    nestedWorker.span_id = "2222222222222227";
    nestedWorker.parent_span_id = handoffLead.span_id;
    const siblingWorker = structuredClone(handoffAgent);
    siblingWorker.span_id = "2222222222222228";
    siblingWorker.parent_span_id = root1.span_id;
    const partialNested = evalFixture(
      multiManifest,
      "handoff",
      { spans: [root1, handoffLead, model1, nestedWorker, siblingWorker], ...emptyExtras },
      base.calls.slice(0, 1),
    );
    assert.equal(checkStatus(partialNested, "subagent-nested").status, "fail");
    assert.equal(partialNested.passed, false);

    // Board framework worker with neither parent_span_id nor links fails cross-process-link.
    const unlinkedWorker = structuredClone(agent1);
    unlinkedWorker.parent_span_id = undefined;
    unlinkedWorker.links = [];
    const boardFail = evalFixture(
      { ...multiManifest, delegation: "cross-process" },
      "handoff",
      { spans: [unlinkedWorker], ...emptyExtras },
      base.calls.slice(0, 1),
    );
    assert.equal(checkStatus(boardFail, "cross-process-link").status, "fail");

    // A Board worker continues the lead's trace but still runs its own CLI turn.
    const continued = (workerCount: number) => {
      const spans = [{ ...root1, op: "cli" }, { ...agent1, parent_span_id: root1.span_id }];
      for (let index = 0; index < workerCount; index++) {
        const workerCli = { ...root1, op: "cli", span_id: `abcdef012345678${index}`, parent_span_id: agent1.span_id };
        spans.push(workerCli, { ...nestedWorker, span_id: `9876543210abcde${index}`, parent_span_id: workerCli.span_id });
      }
      return evalFixture(
        { ...multiManifest, entry: "cli", delegation: "cross-process",
          scenarios: { delegate: { name: "delegate", run: "", turns: 3 } } },
        "delegate",
        { spans, ...emptyExtras },
        base.calls.slice(0, 1),
      );
    };
    assert.equal(checkStatus(continued(2), "turn-is-one-trace").status, "pass");
    assert.equal(checkStatus(continued(1), "turn-is-one-trace").status, "fail");

    // Board worker under an unrelated local parent (no link to lead) + partial-linkage mix both fail; valid link passes.
    const leadAgent = structuredClone(agent1);
    leadAgent.data["gen_ai.agent.name"] = "orchestrator";
    const unrelatedLocalRoot = structuredClone(root1);
    unrelatedLocalRoot.trace_id = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    unrelatedLocalRoot.span_id = "abababababababab";
    unrelatedLocalRoot.parent_span_id = undefined;
    unrelatedLocalRoot.links = [];
    const workerLocalChild = structuredClone(agent2);
    workerLocalChild.trace_id = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    workerLocalChild.span_id = "cdcdcdcdcdcdcdcd";
    workerLocalChild.parent_span_id = unrelatedLocalRoot.span_id;
    workerLocalChild.data["gen_ai.agent.name"] = "researcher";
    workerLocalChild.links = [];

    const boardLocalParentFail = evalFixture(
      { ...multiManifest, delegation: "cross-process" },
      "handoff",
      { spans: [root1, leadAgent, unrelatedLocalRoot, workerLocalChild], ...emptyExtras },
      base.calls.slice(0, 1),
    );
    assert.equal(checkStatus(boardLocalParentFail, "cross-process-link").status, "fail");

    const linkedWorker = structuredClone(workerLocalChild);
    linkedWorker.trace_id = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    linkedWorker.span_id = "efefefefefefefef";
    linkedWorker.parent_span_id = undefined;
    linkedWorker.links = [{ trace_id: leadAgent.trace_id, span_id: leadAgent.span_id }];
    const boardPartialFail = evalFixture(
      { ...multiManifest, delegation: "cross-process" },
      "handoff",
      { spans: [root1, leadAgent, linkedWorker, unrelatedLocalRoot, workerLocalChild], ...emptyExtras },
      base.calls.slice(0, 1),
    );
    assert.equal(checkStatus(boardPartialFail, "cross-process-link").status, "fail");

    const boardLinkedPass = evalFixture(
      { ...multiManifest, delegation: "cross-process" },
      "handoff",
      { spans: [root1, leadAgent, linkedWorker], ...emptyExtras },
      base.calls.slice(0, 1),
    );
    assert.equal(checkStatus(boardLinkedPass, "cross-process-link").status, "pass");

    // Listing a worker name first in manifest.agents must not misidentify the worker as the lead.
    const boardSwappedAgentsPass = evalFixture(
      { ...multiManifest, delegation: "cross-process", agents: ["researcher", "orchestrator"] },
      "handoff",
      { spans: [root1, leadAgent, linkedWorker], ...emptyExtras },
      base.calls.slice(0, 1),
    );
    assert.equal(checkStatus(boardSwappedAgentsPass, "cross-process-link").status, "pass");

    // Linking to a non-lead span in the lead's trace (e.g. HTTP root) fails cross-process-link.
    const wrongSpanLinkedWorker = structuredClone(linkedWorker);
    wrongSpanLinkedWorker.links = [{ trace_id: root1.trace_id, span_id: root1.span_id }];
    const boardWrongLinkFail = evalFixture(
      { ...multiManifest, delegation: "cross-process" },
      "handoff",
      { spans: [root1, leadAgent, wrongSpanLinkedWorker], ...emptyExtras },
      base.calls.slice(0, 1),
    );
    assert.equal(checkStatus(boardWrongLinkFail, "cross-process-link").status, "fail");
  }

  // 2. background: delivered-before-exit, job-root
  {
    const bgManifest: ExampleManifest = {
      ...base.manifest,
      row: "background",
      entry: "cron",
      scenarios: { run: { name: "run", run: "", turns: 1 } },
      privacy: [],
      expectedFailures: [],
    };
    const root = structuredClone(turn1.roots[0]);
    root.op = "http.server";
    const orphanChild = structuredClone(turn1.spans.find(isModelCallSpan)!);
    orphanChild.parent_span_id = "missing000000000";
    // Captured 1 model span while recordedCalls has 2 -> delivered-before-exit fails; http.server root -> job-root fails.
    const bgFail = evalFixture(
      bgManifest,
      "run",
      { spans: [root, orphanChild], ...emptyExtras },
      base.calls.slice(0, 2),
    );
    assert.equal(checkStatus(bgFail, "delivered-before-exit").status, "fail");
    assert.equal(checkStatus(bgFail, "job-root").status, "fail");

    // Recorded model response requesting tool call without captured execute_tool span must fail delivered-before-exit.
    const bgOkRoot = structuredClone(turn1.roots[0]);
    const bgModel = structuredClone(turn1.spans.find(isModelCallSpan)!);
    bgModel.parent_span_id = bgOkRoot.span_id;
    const callWithToolReply = {
      ...base.calls[0],
      responseText: JSON.stringify({
        choices: [{ index: 0, message: { role: "assistant", tool_calls: [{ id: "call_bg_1", type: "function", function: { name: "ping", arguments: "{}" } }] } }],
      }),
    };
    const bgMissingToolFail = evalFixture(
      bgManifest,
      "run",
      { spans: [bgOkRoot, bgModel], ...emptyExtras },
      [callWithToolReply],
    );
    assert.equal(checkStatus(bgMissingToolFail, "delivered-before-exit").status, "fail");
  }

  // 3. channel-bot: user-on-turn
  {
    const botManifest: ExampleManifest = {
      ...base.manifest,
      row: "channel-bot",
      entry: "webhook",
      scenarios: { mention: { name: "mention", run: "", turns: 1 } },
      privacy: [],
      expectedFailures: [],
    };
    const noUserSpans = turn1.spans.map((s) => {
      const c = structuredClone(s);
      delete c.data["user.id"];
      delete c.data["user.email"];
      delete c.data["user.name"];
      delete c.user;
      return c;
    });
    const botFail = evalFixture(botManifest, "mention", { spans: noUserSpans, ...emptyExtras }, base.calls.slice(0, 2));
    assert.equal(checkStatus(botFail, "user-on-turn").status, "fail");
  }

  // 4. rag: query-embedded, retrieval-traced, retrieval-before-answer
  {
    const ragManifest: ExampleManifest = {
      ...base.manifest,
      row: "rag",
      scenarios: { ask: { name: "ask", run: "", turns: 1 } },
      privacy: [],
      expectedFailures: [],
    };
    const noRagSpans = turn1.spans.filter((s) => !isDbSpan(s) && s.op !== "gen_ai.embeddings");
    const missingRagFail = evalFixture(ragManifest, "ask", { spans: noRagSpans, ...emptyExtras }, base.calls.slice(0, 2));
    assert.equal(checkStatus(missingRagFail, "query-embedded").status, "fail");
    assert.equal(checkStatus(missingRagFail, "retrieval-traced").status, "fail");

    const answerSpan = structuredClone(noRagSpans.find(isModelCallSpan)!);
    const lateRetrieval = structuredClone(turn1.spans.find(isDbSpan)!);
    lateRetrieval.data["db.system.name"] = "postgresql";
    lateRetrieval.start_timestamp = answerSpan.start_timestamp + 0.2;
    lateRetrieval.timestamp = answerSpan.start_timestamp + 0.5;
    const orderFail = evalFixture(
      ragManifest,
      "ask",
      { spans: [noRagSpans[0], answerSpan, lateRetrieval], ...emptyExtras },
      base.calls.slice(0, 1),
    );
    assert.equal(checkStatus(orderFail, "retrieval-before-answer").status, "fail");

    // Op-only gen_ai.embeddings span starting after lateRetrieval must NOT count as an answer span.
    const lateEmbed = structuredClone(answerSpan);
    lateEmbed.span_id = "ebeb000011112222";
    lateEmbed.op = "gen_ai.embeddings";
    delete lateEmbed.data["gen_ai.operation.name"];
    lateEmbed.start_timestamp = lateRetrieval.timestamp + 0.1;
    lateEmbed.timestamp = lateRetrieval.timestamp + 0.2;
    const opOnlyEmbedFail = evalFixture(
      ragManifest,
      "ask",
      { spans: [noRagSpans[0], answerSpan, lateRetrieval, lateEmbed], ...emptyExtras },
      base.calls.slice(0, 1),
    );
    assert.equal(checkStatus(opOnlyEmbedFail, "retrieval-before-answer").status, "fail");

    // Retrieval in Turn 1 and answer model call in Turn 2 fails retrieval-before-answer.
    const sepRetRoot = structuredClone(turn1.roots[0]);
    sepRetRoot.trace_id = "cccccccccccccccccccccccccccccccc";
    sepRetRoot.span_id = "1111222233334444";
    const sepRetChild = structuredClone(lateRetrieval);
    sepRetChild.trace_id = sepRetRoot.trace_id;
    sepRetChild.parent_span_id = sepRetRoot.span_id;
    sepRetChild.op = "gen_ai.memory.client";
    sepRetChild.data["gen_ai.operation.name"] = "search_memory";
    sepRetChild.data["gen_ai.memory.store.id"] = "docs";
    sepRetChild.timestamp = answerSpan.start_timestamp - 1;
    const sepTurnFail = evalFixture(
      ragManifest,
      "ask",
      { spans: [noRagSpans[0], answerSpan, sepRetRoot, sepRetChild], ...emptyExtras },
      base.calls.slice(0, 1),
    );
    assert.equal(checkStatus(sepTurnFail, "retrieval-before-answer").status, "fail");

    // An early retrieval does not mask a second late retrieval ending after the answer model call starts.
    const earlyRetrieval = structuredClone(lateRetrieval);
    earlyRetrieval.span_id = "1111222233339991";
    earlyRetrieval.start_timestamp = answerSpan.start_timestamp - 0.5;
    earlyRetrieval.timestamp = answerSpan.start_timestamp - 0.2;
    const mixedRetrievalFail = evalFixture(
      ragManifest,
      "ask",
      { spans: [noRagSpans[0], earlyRetrieval, answerSpan, lateRetrieval], ...emptyExtras },
      base.calls.slice(0, 1),
    );
    assert.equal(checkStatus(mixedRetrievalFail, "retrieval-before-answer").status, "fail");

    // Agentic RAG: an initial tool-selection model call before retrieval followed by a final answer call after retrieval passes.
    const finalAnswerSpan = structuredClone(answerSpan);
    finalAnswerSpan.span_id = "1111222233339992";
    finalAnswerSpan.start_timestamp = lateRetrieval.timestamp + 0.1;
    finalAnswerSpan.timestamp = lateRetrieval.timestamp + 0.3;
    const agenticRagPass = evalFixture(
      ragManifest,
      "ask",
      { spans: [noRagSpans[0], answerSpan, lateRetrieval, finalAnswerSpan], ...emptyExtras },
      base.calls.slice(0, 2),
    );
    assert.equal(checkStatus(agenticRagPass, "retrieval-before-answer").status, "pass");
  }

  // 5. mcp: client-tool-span, server-in-client-trace, mcp-tool-error
  {
    const mcpManifest: ExampleManifest = {
      ...base.manifest,
      row: "mcp",
      scenarios: {
        ask: { name: "ask", run: "", turns: 1 },
        "tool-failure": { name: "tool-failure", run: "", turns: 1 },
      },
      privacy: [],
      expectedFailures: [],
    };
    const noTools = turn1.spans.filter((s) => !isToolSpan(s));
    const separateMcpServer = structuredClone(turn1.roots[0]);
    separateMcpServer.span_id = "3333333333333333";
    separateMcpServer.trace_id = "44444444444444444444444444444444";
    separateMcpServer.parent_span_id = undefined;
    separateMcpServer.op = "mcp.server";
    separateMcpServer.data["mcp.method.name"] = "tools/call";
    const mcpAskFail = evalFixture(
      mcpManifest,
      "ask",
      { spans: [...noTools, separateMcpServer], ...emptyExtras },
      base.calls.slice(0, 1),
    );
    assert.equal(checkStatus(mcpAskFail, "client-tool-span").status, "fail");
    assert.equal(checkStatus(mcpAskFail, "server-in-client-trace").status, "fail");
    // No client tool spans: tools-under-agent skips so client-tool-span carries a waivable failure.
    assert.equal(checkStatus(mcpAskFail, "tools-under-agent").status, "skipped");

    // Separate AI-bearing trace where mcp.server has no client ancestry still fails server-in-client-trace.
    const separateServerRoot = structuredClone(turn1.roots[0]);
    separateServerRoot.trace_id = "77778888999900001111222233334444";
    separateServerRoot.span_id = "8888999900001111";
    separateServerRoot.parent_span_id = undefined;
    const srvChild = structuredClone(separateMcpServer);
    srvChild.trace_id = separateServerRoot.trace_id;
    srvChild.span_id = "9999000011112222";
    srvChild.parent_span_id = separateServerRoot.span_id;
    const srvAiChild = structuredClone(turn1.spans.find(isModelCallSpan)!);
    srvAiChild.trace_id = separateServerRoot.trace_id;
    srvAiChild.span_id = "0000111122223333";
    srvAiChild.parent_span_id = srvChild.span_id;
    const mcpSeparateAiFail = evalFixture(
      mcpManifest,
      "ask",
      { spans: [...noTools, separateServerRoot, srvChild, srvAiChild], ...emptyExtras },
      base.calls.slice(0, 1),
    );
    assert.equal(checkStatus(mcpSeparateAiFail, "server-in-client-trace").status, "fail");

    // mcp.server under a disconnected root in the same trace as client AI spans fails server-in-client-trace.
    const disconnectedRoot = structuredClone(turn1.roots[0]);
    disconnectedRoot.span_id = "dddddddddddddddd";
    disconnectedRoot.parent_span_id = undefined;
    const mcpUnderDisconnected = structuredClone(separateMcpServer);
    mcpUnderDisconnected.trace_id = turn1.roots[0].trace_id;
    mcpUnderDisconnected.parent_span_id = disconnectedRoot.span_id;
    const mcpDisconnectedFail = evalFixture(
      mcpManifest,
      "ask",
      { spans: [...noTools, disconnectedRoot, mcpUnderDisconnected], ...emptyExtras },
      base.calls.slice(0, 1),
    );
    assert.equal(checkStatus(mcpDisconnectedFail, "server-in-client-trace").status, "fail");

    // mcp.server descending from client execute_tool span passes server-in-client-trace.
    const clientTool = turn1.spans.find(isToolSpan)!;
    const nestedMcpServer = structuredClone(separateMcpServer);
    nestedMcpServer.trace_id = clientTool.trace_id;
    nestedMcpServer.parent_span_id = clientTool.span_id;
    nestedMcpServer.data["mcp.tool.name"] = clientTool.data["gen_ai.tool.name"];
    const mcpNestedPass = evalFixture(
      mcpManifest,
      "ask",
      { spans: [...turn1.spans, nestedMcpServer], ...emptyExtras },
      base.calls.slice(0, 1),
    );
    assert.equal(checkStatus(mcpNestedPass, "server-in-client-trace").status, "pass");

    // Server-side execute_tool beneath mcp.server must NOT satisfy client-tool-span.
    const serverSideTool = structuredClone(clientTool);
    serverSideTool.span_id = "abab000011112222";
    serverSideTool.trace_id = separateMcpServer.trace_id;
    serverSideTool.parent_span_id = separateMcpServer.span_id;
    const serverOnlyToolFail = evalFixture(
      mcpManifest,
      "ask",
      { spans: [...noTools, separateMcpServer, serverSideTool], ...emptyExtras },
      base.calls.slice(0, 1),
    );
    assert.equal(checkStatus(serverOnlyToolFail, "client-tool-span").status, "fail");

    // Partial client instrumentation: two mcp.server tool calls with only one client execute_tool span fails client-tool-span.
    const secondMcpServer = structuredClone(nestedMcpServer);
    secondMcpServer.span_id = "3333333333333334";
    const partialClientToolFail = evalFixture(
      mcpManifest,
      "ask",
      { spans: [...turn1.spans, nestedMcpServer, secondMcpServer], ...emptyExtras },
      base.calls.slice(0, 1),
    );
    assert.equal(checkStatus(partialClientToolFail, "client-tool-span").status, "fail");

    const tracking = { ...clientTool, span_id: "3333333333333335", data: { ...clientTool.data, "gen_ai.tool.name": "trackPackage" } };
    const server = { ...secondMcpServer, data: { "mcp.method.name": "tools/call", "gen_ai.tool.name": "trackPackage" } };
    const pairing = () => checkStatus(evalFixture(mcpManifest, "ask", {
      spans: [...turn1.spans, tracking, nestedMcpServer, server], ...emptyExtras,
    }, base.calls.slice(0, 1)), "server-in-client-trace").status;
    assert.equal(pairing(), "fail");
    server.parent_span_id = tracking.span_id;
    assert.equal(pairing(), "pass");
    server.parent_span_id = clientTool.span_id;
    nestedMcpServer.parent_span_id = tracking.span_id;
    assert.equal(pairing(), "fail");
    nestedMcpServer.parent_span_id = clientTool.span_id;

    // Non-tool MCP protocol spans (like tools/list) do not inflate expected MCP tool calls.
    const listToolsMcpServer = structuredClone(secondMcpServer);
    listToolsMcpServer.span_id = "3333333333333335";
    listToolsMcpServer.data["mcp.method.name"] = "tools/list";
    listToolsMcpServer.parent_span_id = turn1.roots[0].span_id;
    const mcpWithListPass = evalFixture(
      mcpManifest,
      "ask",
      { spans: [...turn1.spans, nestedMcpServer, listToolsMcpServer], ...emptyExtras },
      base.calls.slice(0, 1),
    );
    assert.equal(checkStatus(mcpWithListPass, "client-tool-span").status, "pass");
    assert.equal(checkStatus(mcpWithListPass, "server-in-client-trace").status, "pass");
    const unknownRequest = structuredClone(nestedMcpServer);
    delete unknownRequest.data["mcp.method.name"];
    delete unknownRequest.data["mcp.tool.name"];
    unknownRequest.description = "Streamable HTTP";
    const discoveryOnly = evalFixture(
      mcpManifest,
      "ask",
      { spans: [...turn1.spans, listToolsMcpServer, unknownRequest], ...emptyExtras },
      base.calls.slice(0, 1),
    );
    assert.equal(checkStatus(discoveryOnly, "server-in-client-trace").status, "fail");

    separateMcpServer.trace_id = turn1.roots[0].trace_id;
    separateMcpServer.status = "ok";
    const mcpErrFail = evalFixture(
      mcpManifest,
      "tool-failure",
      { spans: [...noTools, separateMcpServer], ...emptyExtras },
      base.calls.slice(0, 1),
    );
    assert.equal(checkStatus(mcpErrFail, "mcp-tool-error").status, "fail");

    // In tool-failure, an errored mcp.server with an ok client execute_tool ancestor must fail mcp-tool-error, and pass when both carry tool_error.
    const errServerChild = structuredClone(separateMcpServer);
    errServerChild.span_id = "cdcd000011112222";
    errServerChild.trace_id = clientTool.trace_id;
    errServerChild.parent_span_id = clientTool.span_id;
    errServerChild.status = "error";
    errServerChild.data["error.type"] = "tool_error";
    const okClientTool = structuredClone(clientTool);
    okClientTool.status = "ok";
    const mcpClientOkFail = evalFixture(
      mcpManifest,
      "tool-failure",
      {
        spans: [
          ...turn1.spans.map((s) => (s.span_id === clientTool.span_id ? okClientTool : s)),
          errServerChild,
        ],
        ...emptyExtras,
      },
      base.calls.slice(0, 1),
    );
    assert.equal(checkStatus(mcpClientOkFail, "mcp-tool-error").status, "fail");

    const errClientTool = structuredClone(clientTool);
    errClientTool.status = "error";
    errClientTool.data["error.type"] = "tool_error";
    const mcpClientErrPass = evalFixture(
      mcpManifest,
      "tool-failure",
      {
        spans: [
          ...turn1.spans.map((s) => (s.span_id === clientTool.span_id ? errClientTool : s)),
          errServerChild,
        ],
        ...emptyExtras,
      },
      base.calls.slice(0, 1),
    );
    assert.equal(checkStatus(mcpClientErrPass, "mcp-tool-error").status, "pass");
  }

  // 6. classifier: decision-span, decision-before-agent, judge-after-agent, out-of-scope-no-agent
  {
    const clsManifest: ExampleManifest = {
      ...base.manifest,
      row: "classifier",
      scenarios: {
        route: { name: "route", run: "", turns: 1 },
        "out-of-scope": { name: "out-of-scope", run: "", turns: 1 },
        "provider-error": { name: "provider-error", run: "", turns: 1, modes: ["emulated"] },
      },
      privacy: [],
      expectedFailures: [],
    };
    const noDecideFail = evalFixture(
      clsManifest,
      "route",
      { spans: turn1.spans, ...emptyExtras },
      base.calls.slice(0, 2),
    );
    assert.equal(checkStatus(noDecideFail, "decision-span").status, "fail");
    assert.equal(checkStatus(noDecideFail, "judge-after-agent").status, "fail");

    const agent = turn1.spans.find(isAgentSpan)!;
    const lateGate = structuredClone(turn1.spans.find(isModelCallSpan)!);
    lateGate.span_id = "5555555555555555";
    lateGate.op = "gen_ai.decide";
    lateGate.parent_span_id = agent.parent_span_id;
    lateGate.data["gen_ai.operation.name"] = "decide";
    lateGate.data["gen_ai.conversation.id"] = agent.data["gen_ai.conversation.id"];
    lateGate.start_timestamp = agent.start_timestamp;
    lateGate.timestamp = agent.start_timestamp + 0.5;
    const earlyJudge = structuredClone(lateGate);
    earlyJudge.span_id = "6666666666666666";
    earlyJudge.start_timestamp = agent.timestamp - 0.1; // starts BEFORE agent ends!
    earlyJudge.timestamp = agent.timestamp + 0.2;
    const orderClsFail = evalFixture(
      clsManifest,
      "route",
      { spans: [...turn1.spans, lateGate, earlyJudge], ...emptyExtras },
      base.calls.slice(0, 2),
    );
    assert.equal(checkStatus(orderClsFail, "decision-before-agent").status, "fail");
    assert.equal(checkStatus(orderClsFail, "judge-after-agent").status, "fail");

    // Valid gate -> root agent (with nested subagent) -> sibling judge topology passes both ordering checks.
    const gateBefore = structuredClone(lateGate);
    gateBefore.span_id = "6666666666666661";
    gateBefore.start_timestamp = agent.start_timestamp - 0.1;
    gateBefore.timestamp = agent.start_timestamp - 0.01;
    const nestedChildAgent = structuredClone(agent);
    nestedChildAgent.span_id = "6666666666666662";
    nestedChildAgent.parent_span_id = agent.span_id;
    nestedChildAgent.start_timestamp = agent.start_timestamp + 0.02;
    nestedChildAgent.timestamp = agent.timestamp - 0.02;
    const validJudge = structuredClone(lateGate);
    validJudge.span_id = "6666666666666663";
    validJudge.start_timestamp = agent.timestamp + 0.01;
    validJudge.timestamp = agent.timestamp + 0.1;
    const nestedSubagentClsPass = evalFixture(
      clsManifest,
      "route",
      { spans: [...turn1.spans, gateBefore, nestedChildAgent, validJudge], ...emptyExtras },
      base.calls.slice(0, 2),
    );
    assert.equal(checkStatus(nestedSubagentClsPass, "decision-before-agent").status, "pass");
    assert.equal(checkStatus(nestedSubagentClsPass, "judge-after-agent").status, "pass");

    const oosAgentFail = evalFixture(
      clsManifest,
      "out-of-scope",
      { spans: [...turn1.spans, lateGate], ...emptyExtras },
      base.calls.slice(0, 1),
    );
    assert.equal(checkStatus(oosAgentFail, "out-of-scope-no-agent").status, "fail");

    // In-agent router topology: decide is a child of agent ending before child chat model span starts -> pass.
    const routerModel = structuredClone(turn1.spans.find(isModelCallSpan)!);
    const inAgentRouter = structuredClone(lateGate);
    inAgentRouter.parent_span_id = agent.span_id;
    inAgentRouter.start_timestamp = agent.start_timestamp + 0.01;
    inAgentRouter.timestamp = agent.start_timestamp + 0.05;
    routerModel.parent_span_id = agent.span_id;
    routerModel.start_timestamp = inAgentRouter.timestamp + 0.01;
    routerModel.timestamp = routerModel.start_timestamp + 0.1;
    const inAgentPass = evalFixture(
      clsManifest,
      "route",
      { spans: [turn1.roots[0], agent, inAgentRouter, routerModel], ...emptyExtras },
      base.calls.slice(0, 1),
    );
    assert.equal(checkStatus(inAgentPass, "decision-before-agent").status, "pass");

    // Valid out-of-scope capture (no invoke_agent spans) skips agents-named and agent-name-on-children and passes.
    const validOosDecide = structuredClone(lateGate);
    validOosDecide.status = "ok";
    validOosDecide.parent_span_id = turn1.roots[0].span_id;
    validOosDecide.data["gen_ai.input.messages"] = JSON.stringify({
      questions: [{ id: "in_scope", choices: ["yes", "no"] }],
    });
    validOosDecide.data["gen_ai.output.messages"] = JSON.stringify({
      answers: [{ id: "in_scope", answer: "no", confidence: 0.99 }],
    });
    const oosPass = evalFixture(
      clsManifest,
      "out-of-scope",
      { spans: [turn1.roots[0], validOosDecide], ...emptyExtras },
      base.calls.slice(0, 1),
    );
    assert.equal(checkStatus(oosPass, "agents-named").status, "skipped");
    assert.equal(checkStatus(oosPass, "agent-name-on-children").status, "skipped");
    assert.equal(checkStatus(oosPass, "out-of-scope-no-agent").status, "pass");
    assert.equal(oosPass.passed, true);

    // Provider error on gate decide (no agent spans, no output messages) skips agent/content checks and passes classifier provider-error.
    const failedDecide = structuredClone(validOosDecide);
    failedDecide.status = "error";
    delete failedDecide.data["gen_ai.output.messages"];
    delete failedDecide.data["gen_ai.usage.input_tokens"];
    delete failedDecide.data["gen_ai.usage.output_tokens"];
    delete failedDecide.data["gen_ai.usage.total_tokens"];
    delete failedDecide.data["gen_ai.usage.cache_read.input_tokens"];
    delete failedDecide.data["gen_ai.usage.reasoning.output_tokens"];
    const clsErrPass = evalFixture(
      clsManifest,
      "provider-error",
      {
        spans: [turn1.roots[0], failedDecide],
        events: [
          {
            event_id: "ev-decide-err",
            trace_id: turn1.roots[0].trace_id,
            tags: { "gen_ai.conversation.id": String(failedDecide.data["gen_ai.conversation.id"]) },
          },
        ],
        logs: [],
        checkIns: [],
        rawTexts: [],
        failures: [],
        forwardingErrors: [],
      },
      base.calls.slice(0, 1),
    );
    assert.equal(checkStatus(clsErrPass, "decision-before-agent").status, "skipped");
    assert.equal(checkStatus(clsErrPass, "decision-content").status, "skipped");
    assert.equal(checkStatus(clsErrPass, "provider-error-is-issue").status, "pass");
    assert.equal(clsErrPass.passed, true);
  }

  // Loopback HTTP spans to non-model emulators (distinct port) are classified as app spans, not model API calls.
  {
    const ghSpan = structuredClone(turn1.spans.find(isDbSpan)!);
    ghSpan.span_id = "7777777777777777";
    ghSpan.op = "http.client";
    delete ghSpan.data["db.system.name"];
    delete ghSpan.data["db.statement"];
    ghSpan.data["http.request.method"] = "POST";
    ghSpan.data["server.address"] = "127.0.0.1";
    ghSpan.data["server.port"] = 54321;
    ghSpan.data["url.full"] = "http://127.0.0.1:54321/repos/acme/app/pulls";
    const nonDbTurnSpans = turn1.spans.filter((s) => !isDbSpan(s));
    const loopbackCalls = [
      { ...base.calls[0], targetUrl: "http://127.0.0.1:49000/v1/chat/completions" },
      {
        seq: 20,
        time: new Date().toISOString(),
        upstream: "github",
        method: "POST",
        path: "/repos/acme/app/pulls",
        targetUrl: "http://127.0.0.1:54321/repos/acme/app/pulls",
        headers: {},
        rawBody: "{}",
        status: 201,
        costUsd: 0,
      },
    ];
    const nestedAppOk = evalFixture(
      base.manifest,
      "two-turns",
      { spans: [...nonDbTurnSpans, ghSpan], ...emptyExtras },
      loopbackCalls,
    );
    assert.equal(checkStatus(nestedAppOk, "app-spans-under-tool").status, "pass");

    const unnestedGhSpan = structuredClone(ghSpan);
    unnestedGhSpan.parent_span_id = turn1.roots[0].span_id;
    const unnestedAppFail = evalFixture(
      base.manifest,
      "two-turns",
      { spans: [...nonDbTurnSpans, unnestedGhSpan], ...emptyExtras },
      loopbackCalls,
    );
    assert.equal(checkStatus(unnestedAppFail, "app-spans-under-tool").status, "fail");

    // Known non-model origin still classified as app span even when nested under a model-call span alongside a nested DB span.
    const modelChildGhSpan = structuredClone(ghSpan);
    modelChildGhSpan.parent_span_id = turn1.spans.find(isModelCallSpan)!.span_id;
    const modelChildFail = evalFixture(
      base.manifest,
      "two-turns",
      { spans: [...turn1.spans, modelChildGhSpan], ...emptyExtras },
      loopbackCalls,
    );
    assert.equal(checkStatus(modelChildFail, "app-spans-under-tool").status, "fail");

    // App HTTP span (api.acmepay.test) nested directly under a model-call span also fails app-spans-under-tool.
    const acmeSpan = structuredClone(ghSpan);
    acmeSpan.span_id = "8888888888888888";
    acmeSpan.parent_span_id = turn1.spans.find(isModelCallSpan)!.span_id;
    acmeSpan.data["server.address"] = "api.acmepay.test";
    delete acmeSpan.data["server.port"];
    acmeSpan.data["url.full"] = "https://api.acmepay.test/v1/refunds";
    const acmeModelChildFail = evalFixture(
      base.manifest,
      "two-turns",
      { spans: [...turn1.spans, acmeSpan], ...emptyExtras },
      base.calls.slice(0, 2),
    );
    assert.equal(checkStatus(acmeModelChildFail, "app-spans-under-tool").status, "fail");
  }
});

test("content-off-keeps-spans ignores an empty stripped tool result but fails on a real one", () => {
  const fxEmpty = loadJsSpanV2Fixture("zdr-tenant");
  fxEmpty.capture.spans.find(isToolSpan)!.data["gen_ai.tool.call.result"] = "{}";
  const resEmpty = evalFixture(fxEmpty.manifest, "zdr-tenant", fxEmpty.capture, fxEmpty.calls);
  assert.equal(checkStatus(resEmpty, "content-off-keeps-spans").status, "pass");

  const fxAddress = loadJsSpanV2Fixture("zdr-tenant");
  fxAddress.capture.spans.find(isToolSpan)!.data["gen_ai.tool.call.result"] = JSON.stringify({
    deliveringTo: "221B Baker Street, London",
  });
  const resAddress = evalFixture(fxAddress.manifest, "zdr-tenant", fxAddress.capture, fxAddress.calls);
  assert.equal(checkStatus(resAddress, "content-off-keeps-spans").status, "fail");
});

test("an expected failure narrowed with missing: error.type still fails when the tool span loses its error status", () => {
  const fx = loadJsSpanV2Fixture("tool-failure");
  fx.manifest.expectedFailures = [
    { check: "failed-tool-is-error", ledger: "no-tool-error-type", missing: ["error.type"] },
  ];
  const resGap = evalFixture(fx.manifest, "tool-failure", fx.capture, fx.calls);
  assert.equal(checkStatus(resGap, "failed-tool-is-error").expectedFailure, true);
  assert.ok(!resGap.unexpectedFailures.includes("failed-tool-is-error"));

  for (const s of fx.capture.spans.filter(isToolSpan)) s.status = "ok";
  const resRegressed = evalFixture(fx.manifest, "tool-failure", fx.capture, fx.calls);
  assert.equal(checkStatus(resRegressed, "failed-tool-is-error").status, "fail");
  assert.ok(resRegressed.unexpectedFailures.includes("failed-tool-is-error"));
  assert.equal(resRegressed.passed, false);
});

// background/js-flue expects one gap in conversation-boundary: each delegated agent starts its own id.
// These replays break the grouping in other ways, which the expectation must not excuse.
function flueSpans(fx: ReturnType<typeof loadJsFlueRunCapture>) {
  const byId = new Map(fx.capture.spans.map((s) => [s.span_id, s]));
  const agentAncestor = (s: (typeof fx.capture.spans)[number]) => {
    for (let p = byId.get(s.parent_span_id ?? ""); p; p = byId.get(p.parent_span_id ?? "")) {
      if (isAgentSpan(p)) return p;
    }
    return undefined;
  };
  const traces = [...new Set(fx.capture.spans.map((s) => s.trace_id))];
  const delegated = fx.capture.spans.filter((s) => isAgentSpan(s) && agentAncestor(s));
  return { agentAncestor, traces, delegated };
}

function expectBoundaryRegression(fx: ReturnType<typeof loadJsFlueRunCapture>): void {
  const res = evalFixture(fx.manifest, "run", fx.capture, []);
  assert.equal(checkStatus(res, "conversation-boundary").status, "fail");
  assert.ok(res.unexpectedFailures.includes("conversation-boundary"));
}

test("js-flue: a subagent conversation id reused by the next run is not excused", () => {
  const fx = loadJsFlueRunCapture();
  const { agentAncestor, traces, delegated } = flueSpans(fx);
  const [first, second] = traces.map((t) => delegated.filter((a) => a.trace_id === t));
  const reusedId = first[0].data["gen_ai.conversation.id"];
  const replaced = second[0];
  for (const s of fx.capture.spans) {
    if (s === replaced || agentAncestor(s) === replaced) s.data["gen_ai.conversation.id"] = reusedId;
  }
  expectBoundaryRegression(fx);
});

test("js-flue: a lead model call moved into an unrelated conversation is not excused", () => {
  const fx = loadJsFlueRunCapture();
  const { agentAncestor } = flueSpans(fx);
  const leadChat = fx.capture.spans.find((s) => isModelCallSpan(s) && agentAncestor(s) && !agentAncestor(agentAncestor(s)!));
  assert.ok(leadChat);
  leadChat.data["gen_ai.conversation.id"] = "conv_unrelated";
  expectBoundaryRegression(fx);
});

test("js-flue: two subagents of one run sharing a conversation id are not excused", () => {
  const fx = loadJsFlueRunCapture();
  const { agentAncestor, traces, delegated } = flueSpans(fx);
  const [first, second] = delegated.filter((a) => a.trace_id === traces[0]);
  const sharedId = first.data["gen_ai.conversation.id"];
  for (const s of fx.capture.spans) {
    if (s === second || agentAncestor(s) === second) s.data["gen_ai.conversation.id"] = sharedId;
  }
  expectBoundaryRegression(fx);
});
