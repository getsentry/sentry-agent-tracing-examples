import assert from "node:assert/strict";
import test from "node:test";
import { evaluateScenario } from "../src/evaluator/index.ts";
import { loadJsSpanV2Fixture } from "./fixture-loader.ts";

/** Repeatable random numbers from 0 to 1 (mulberry32). */
function random(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("no local check depends on the order spans, errors and logs arrive in, or on one arriving twice", () => {
  const next = random(20261225);
  const redeliver = <T>(items: T[]): T[] =>
    [...items, ...items.filter(() => next() < 0.3)]
      .map((item) => ({ item: structuredClone(item), at: next() }))
      .sort((a, b) => a.at - b.at)
      .map(({ item }) => item);

  for (const scenario of ["two-turns", "tool-failure", "provider-error", "regular-tenant", "zdr-tenant"]) {
    const { manifest, capture, calls } = loadJsSpanV2Fixture(scenario);
    const verdict = (received: typeof capture) =>
      evaluateScenario(
        { cell: "chat/js-ai-sdk", manifest, scenarioName: scenario, mode: "emulated", capture: received, recordedCalls: calls },
        { didHappen: true, blocked: false, exitCode: 0, recordedModelCalls: calls.length, strictModeMisses: 0, costUsd: 0 },
      ).checks.map((check) => [check.id, check.status, check.missing?.toSorted()]);
    const expected = verdict(capture);
    for (let i = 0; i < 10; i++) {
      const received = {
        ...capture,
        spans: redeliver(capture.spans),
        events: redeliver(capture.events),
        logs: redeliver(capture.logs),
      };
      assert.deepEqual(verdict(received), expected, `${scenario}, delivery ${i}`);
    }
  }
});
