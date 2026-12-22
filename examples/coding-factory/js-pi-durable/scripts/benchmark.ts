import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";

import { build } from "esbuild";
import { convertV4MiniflareOptions, Miniflare, Response } from "miniflare";
import { z } from "zod";

import { readFactory, workerDefines } from "../infra/definition.ts";
import { inOrder } from "../src/core/sequence.ts";
import { hasText } from "../src/core/text.ts";
import { required } from "../src/testing/required.ts";
import { triage } from "../src/testing/triage.ts";

const { values } = parseArgs({
  options: { live: { type: "boolean" }, candidate: { type: "string" } },
});
const apiKey =
  values.live === true ? process.env.OPENROUTER_API_KEY : undefined;
if (values.live === true && !hasText(apiKey)) {
  throw new Error("--live requires OPENROUTER_API_KEY");
}
const { evaluation, program } = readFactory();
if (!evaluation) {
  throw new Error("No triage benchmark");
}
const { configurations, tasks, rubric } = evaluation;
type Trial = (typeof tasks)[number];
const variants =
  values.candidate === undefined
    ? configurations.map(({ name, workers }) => {
        const candidate = structuredClone(program);
        if (workers) {
          candidate.workers.triager.model = workers[0].model;
        }
        return { name, candidate };
      })
    : [
        { name: "base", candidate: program },
        { name: "candidate", candidate: readFactory(values.candidate).program },
      ];

const state = z.discriminatedUnion("status", [
  z.object({ status: z.literal("running") }),
  z.object({
    status: z.enum(["failed", "done"]),
    costMicros: z.number(),
    run: z
      .object({
        version: z.string(),
        startedAt: z.number(),
        finishedAt: z.number(),
        model: z.string(),
      })
      .optional(),
    result: z
      .object({ verdict: z.string(), targetRepo: z.string().optional() })
      .optional(),
  }),
]);

const trial = async (instance: Miniflare, task: Trial) => {
  const expected = task["x-pi"];
  const body = JSON.stringify({
    id: task.id,
    title: task.title,
    prompt: task.prompt,
    repo: expected.repo,
    evidence: expected.evidence,
  });
  const deadline = Date.now() + 120_000;
  const poll = async (): Promise<
    Exclude<z.infer<typeof state>, { status: "running" }>
  > => {
    const response = await instance.dispatchFetch("https://replay.invalid/", {
      method: "POST",
      body,
    });
    if (!response.ok) {
      throw new Error(
        `Local triager could not start: ${await response.text()}`
      );
    }
    const answer = state.parse(await response.json());
    if (answer.status !== "running") {
      return answer;
    }
    if (Date.now() > deadline) {
      throw new Error("Triage did not finish within two minutes");
    }
    await delay(200);
    return await poll();
  };
  const { result, costMicros, run } = await poll();
  const { match } = rubric.data["x-pi"];
  const pass =
    result?.verdict === expected.verdict &&
    (match === "verdict" ||
      result.targetRepo === undefined ||
      result.targetRepo === expected.repo);
  const label = rubric.data.labels[pass ? 0 : 1];
  return {
    task: task.id,
    model: run?.model,
    version: run?.version,
    verdict: result?.verdict ?? "failed",
    expected: expected.verdict,
    score: label.score,
    passed: label.score >= rubric.data.passingScore,
    costMicros: hasText(apiKey) ? costMicros : null,
    elapsedMs: run ? run.finishedAt - run.startedAt : null,
  };
};

const compare = async ({ name, candidate }: (typeof variants)[number]) => {
  const { outputFiles } = await build({
    entryPoints: ["scripts/triage-worker.ts"],
    define: workerDefines(candidate),
    bundle: true,
    write: false,
    format: "esm",
    conditions: ["factory-scenario", "workerd", "worker", "browser"],
    external: ["cloudflare:*", "node:*"],
  });
  const instance = new Miniflare(
    convertV4MiniflareOptions({
      script: required(outputFiles[0]).text,
      modules: true,
      cf: false,
      compatibilityDate: "2026-11-15",
      compatibilityFlags: ["nodejs_compat"],
      durableObjects: {
        TRIAGER: { className: "TriagerAgent", useSQLite: true },
      },
      bindings: { OPENROUTER_API_KEY: "local-only", FACTORY_STAGE: "pr-1" },
      async outboundService(request) {
        if (
          request.url !== "https://openrouter.ai/api/v1/chat/completions" ||
          request.method !== "POST"
        ) {
          throw new Error("Unexpected network request during triage");
        }
        const body = await request.text();
        if (hasText(apiKey)) {
          const response = await fetch(request.url, {
            method: "POST",
            body,
            redirect: "error",
            headers: {
              "content-type": "application/json",
              authorization: `Bearer ${apiKey}`,
            },
          });
          if (!response.ok) {
            console.error(`${name}: OpenRouter HTTP ${response.status}`);
          }
          return new Response(response.body, {
            status: response.status,
            headers: {
              "content-type":
                response.headers.get("content-type") ?? "text/event-stream",
            },
          });
        }
        // Independent of the answer key. Editing an expectation must change the score.
        return body.includes("listBooks")
          ? triage({
              verdict: "fix",
              summary: "Guard the last page",
              targetRepo: "getsentry/coding-factory-fixture",
              rootCauseHypothesis: "Offset exceeds available books",
            })
          : triage({
              verdict: "report",
              summary: "No confirmed defect",
              findings: "Inspect the preceding hour",
            });
      },
    })
  );
  try {
    const results = [];
    for await (const row of inOrder(tasks, (task) => trial(instance, task))) {
      results.push(row);
    }
    return { name, results };
  } finally {
    await instance.dispose();
  }
};

const comparisons = [];
for await (const variant of inOrder(variants, compare)) {
  comparisons.push(variant);
}
console.log(
  JSON.stringify(
    {
      mode: hasText(apiKey) ? "live" : "scripted",
      suite: evaluation.name,
      scorer: rubric.data.name,
      comparisons,
    },
    null,
    2
  )
);
if (comparisons.some(({ results }) => results.some((row) => !row.passed))) {
  process.exitCode = 1;
}
