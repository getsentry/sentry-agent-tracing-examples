import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { board } from "@vercel/board";
import { local } from "@vercel/board/backend-local";
import { traceContext, traceLabels } from "./trace-labels.ts";

test("a worker can resume the planner's trace when baggage exceeds Board's label limit", async () => {
  const dir = await mkdtemp(join(tmpdir(), "meetup-test-"));
  const backend = local({ dir });
  try {
    const team = board({ backend });
    const sentryTrace = "a".repeat(32) + "-" + "b".repeat(16) + "-1";
    const baggage = "sentry-release=" + "a".repeat(240) + ",sentry-sampled=true";
    const labels = traceLabels({ "sentry-trace": sentryTrace, baggage });
    await team.tasks.create("meetup", { text: "Check capacity", labels });
    const claim = await team.tasks.claim({ channel: "meetup" });
    assert.ok(claim);
    assert.deepEqual(traceContext(claim.task.labels), { sentryTrace, baggage });
  } finally {
    await backend.close();
    await rm(dir, { recursive: true, force: true });
  }
});
