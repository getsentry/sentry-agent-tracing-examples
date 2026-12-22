import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHmac, generateKeyPairSync, randomUUID } from "node:crypto";
import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import paths from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import * as Schema from "effect/Schema";
import { convertV4MiniflareOptions, Miniflare, Response } from "miniflare";
import { build } from "vite";
import { z } from "zod";

import pages from "../src/adapters/fixtures/pages.json" with { type: "json" };
import { ActivityPageSchema } from "../src/core/factory-screen.ts";
import { hasText } from "../src/core/text.ts";
import { readTicket } from "../src/testing/read-ticket.ts";
import { Docker, repo } from "./docker.ts";

const [scenario] = process.argv.slice(2);
assert.ok(hasText(scenario), "Expected a scenario name");
const apiKey = process.env.OPENROUTER_API_KEY;
assert.ok(hasText(apiKey), "Expected the checker to supply OPENROUTER_API_KEY");
const origin = "https://factory.example";
const project = "coding-factory-fixture-prod";
const ticket = "CODING-FACTORY-FIXTURE-PROD-1";
const issue = {
  id: "1234",
  shortId: ticket,
  project: { id: "123", slug: project },
  status: "unresolved",
  title:
    scenario === "decline"
      ? "AbortError: caller closed the connection during a normal cancellation"
      : "TypeError reading id past the last book (GET /books?offset=3&limit=5)",
};
const localOrigins = new Set<string>();
const local = (name: string) => {
  const url = process.env[name];
  assert.ok(
    hasText(url) && new URL(url).hostname === "127.0.0.1",
    `Run with the checker to supply ${name}`
  );
  localOrigins.add(new URL(url).origin);
  return url;
};
const sentry = local("SENTRY_API_BASE_URL");
const github = local("GITHUB_API_BASE_URL");
const models = local("MODEL_BASE_URL");
const dsn = local("SENTRY_DSN");
const event = {
  title: issue.title,
  dateCreated: "2026-12-16T01:20:30.994000Z",
  eventID: "a".repeat(32),
  contexts: { trace: { trace_id: "b".repeat(32) } },
  entries: [
    {
      type: "exception",
      data: {
        values: [
          scenario === "decline"
            ? {
                type: "AbortError",
                value:
                  "The caller cancelled their own request. This is expected, with no app error.",
              }
            : {
                type: "TypeError",
                value: issue.title,
                stacktrace: {
                  frames: [
                    {
                      filename: "src/books.ts",
                      function: "listBooks",
                      lineNo: 15,
                      inApp: true,
                    },
                    {
                      filename: "src/books.ts",
                      function: "summarize",
                      lineNo: 21,
                      inApp: true,
                    },
                  ],
                },
              },
        ],
      },
    },
  ],
};
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const bundle = await build({
  logLevel: "error",
  define: { WITH_EXTENSIONS: JSON.stringify(scenario === "ticket-restart") },
  ssr: {
    noExternal: true,
    target: "webworker",
    resolve: {
      conditions: [
        "factory-scenario",
        "workerd",
        "worker",
        "browser",
        "module",
      ],
    },
  },
  build: {
    ssr: "scenarios/worker.ts",
    write: false,
    target: "esnext",
    rolldownOptions: {
      external: [/^cloudflare:/u, /^node:/u],
      output: { codeSplitting: false },
    },
  },
});
assert.ok("output" in bundle);
const [chunk] = bundle.output;
assert.ok(chunk.type === "chunk");
const sandbox = new Docker(github, scenario === "tool-failure");
const storage = mkdtempSync(paths.join(tmpdir(), "factory-"));
const interrupted = Promise.withResolvers<true>();
const release = Promise.withResolvers<true>();
const restarted = Promise.withResolvers<true>();
let blocked = false;
let flagRead = false;
let deployedRelease: string | undefined;
let previousEvent: typeof event | undefined;
// Only the merged build has recorded page spans. Other releases have no traffic.
const matchesRelease = ({ origin: host, pathname, searchParams }: URL) =>
  hasText(deployedRelease) &&
  host === new URL(sentry).origin &&
  pathname.endsWith("/events/") &&
  searchParams.get("dataset") === "spans" &&
  searchParams.get("project") === project &&
  searchParams.get("environment") === "production" &&
  searchParams.get("query") ===
    `span.op:books.page release:"${deployedRelease}"`;

const start = () =>
  new Miniflare(
    convertV4MiniflareOptions({
      unsafeHandleRuntimeRestart: () => {
        restarted.resolve(true);
      },
      modules: true,
      script: chunk.code,
      compatibilityDate: "2026-11-15",
      compatibilityFlags: ["nodejs_compat"],
      cf: false,
      resourcePersistencePath: storage,
      bindings: {
        SCENARIO: scenario,
        FACTORY_ORIGIN: origin,
        FACTORY_STAGE: "prod",
        FACTORY_TEAM_SLUG: "factory",
        FACTORY_PROJECTS: JSON.stringify({ "123": project }),
        SENTRY_DSN: dsn,
        SENTRY_API_BASE_URL: sentry,
        SENTRY_INTERNAL_TOKEN: "fixture",
        GITHUB_APP_ID: "1",
        GITHUB_APP_PRIVATE_KEY: privateKey
          .export({ type: "pkcs1", format: "pem" })
          .toString(),
        GITHUB_API_BASE_URL: github,
        GITHUB_WEBHOOK_SECRET: "github",
        SENTRY_WEBHOOK_SECRET: "sentry",
        MODEL_BASE_URL: models,
        OPENROUTER_API_KEY: apiKey,
      },
      durableObjects: {
        SETUP: "SetupObject",
        TICKET: "TicketObject",
        CAPACITY: "CapacityObject",
        INBOX: "IssueInboxObject",
        TRIAGER: { className: "TriagerAgent", useSQLite: true },
        FIXER: { className: "FixerAgent", useSQLite: true },
        REVIEWER: { className: "ReviewerAgent", useSQLite: true },
        SANDBOX: "DockerSandbox",
      },
      serviceBindings: { DOCKER: (request) => sandbox.handle(request) },
      async outboundService(request) {
        const url = new URL(request.url);
        assert.ok(localOrigins.has(url.origin), url.origin);
        if (previousEvent && url.pathname.endsWith("/events/latest/")) {
          const stale = previousEvent;
          previousEvent = undefined;
          return Response.json(stale);
        }
        if (matchesRelease(url)) {
          return Response.json({ data: pages.fix });
        }
        if (url.origin === github && url.pathname.endsWith("/installation")) {
          return Response.json({ id: 2 });
        }
        if (url.origin === github && url.pathname.endsWith("/access_tokens")) {
          return Response.json({
            token: "ghp_factory",
            expires_at: "2030-01-01",
          });
        }
        if (
          scenario === "ticket-restart" &&
          url.origin === models &&
          (!flagRead || (!blocked && sandbox.pushes.length === 1))
        ) {
          const { messages, model } = z
            .object({
              model: z.string(),
              messages: z.array(
                z.object({ role: z.string(), content: z.unknown() })
              ),
            })
            .parse(await request.clone().json());
          flagRead ||= messages.some(
            (message) =>
              message.role === "tool" && message.content === "enabled"
          );
          if (
            !blocked &&
            sandbox.pushes.length === 1 &&
            model.includes("sonnet")
          ) {
            blocked = true;
            interrupted.resolve(true);
            await release.promise;
            return new Response(null, { status: 503 });
          }
        }
        const outbound = new Headers(Object.fromEntries(request.headers));
        for (const header of [
          "transfer-encoding",
          "connection",
          "host",
          "content-length",
        ]) {
          outbound.delete(header);
        }
        const response = await fetch(request.url, {
          method: request.method,
          headers: outbound,
          body: request.body && (await request.arrayBuffer()),
          redirect: "manual",
        }).catch((error: unknown) => {
          console.error(error);
          throw error;
        });
        if (!response.ok) {
          console.error(request.method, url.pathname, response.status);
        }
        const headers = new Headers(response.headers);
        headers.delete("content-encoding");
        headers.delete("content-length");
        return new Response(response.body, {
          status: response.status,
          headers: Object.fromEntries(headers),
        });
      },
    })
  );
const mf = start();

const send = async (resource: string, payload: unknown) => {
  const body = JSON.stringify(payload);
  const service =
    resource === "pull_request" || resource === "check_suite"
      ? "github"
      : "sentry";
  const signature = createHmac("sha256", service).update(body).digest("hex");
  const response = await mf.dispatchFetch(`${origin}/api/webhooks/${service}`, {
    method: "POST",
    body,
    headers:
      service === "github"
        ? {
            "x-github-delivery": randomUUID(),
            "x-github-event": resource,
            "x-hub-signature-256": `sha256=${signature}`,
          }
        : {
            "request-id": randomUUID(),
            "sentry-hook-resource": resource,
            "sentry-hook-signature": signature,
          },
  });
  assert.equal(response.status, 204, await response.text());
};

const view = async () => {
  const response = await mf.dispatchFetch(`${origin}/ticket/${ticket}`);
  return readTicket(await response.json());
};
const waitFor = async (state: string) => {
  const until = Date.now() + 300_000;
  const check = async (
    previous: string
  ): Promise<ReturnType<typeof readTicket>> => {
    const current = await view();
    const where = [
      current.state,
      ...current.pendingCommands.map((e) => `${e.kind}/${e.retries}`),
    ].join(" ");
    if (where !== previous) {
      console.log(where, current.spendMicros, current.stuckReason ?? "");
    }

    const awaitingCheck =
      state === "merged" &&
      current.meta.verification?.status === "waiting" &&
      current.meta.verification.checkedAt === undefined;
    if (
      !current.pendingCommands.length &&
      current.state === state &&
      !awaitingCheck
    ) {
      return current;
    }
    const ended = ["stuck", "declined", "reported", "abandoned"].includes(
      current.state
    );
    assert.ok(
      Date.now() < until && (!ended || current.pendingCommands.length > 0),
      `Expected ${state}, got ${where}: ${current.stuckReason ?? ""}`
    );
    await delay(300);
    return await check(where);
  };
  return await check("");
};

const readRuns = async (current: ReturnType<typeof readTicket>) => {
  const history = [...(current.meta.activity ?? [])];
  const earlier = async (remaining: number): Promise<void> => {
    if (remaining <= 0) {
      return;
    }
    const response = await mf.dispatchFetch(
      `${origin}/activity/${ticket}?before=${remaining + 1}`
    );
    const page = Schema.decodeUnknownSync(ActivityPageSchema)(
      await response.json()
    );
    assert.ok(page.entries.length > 0);
    history.push(...page.entries);
    await earlier(remaining - page.entries.length);
  };
  await earlier((current.meta.activityCount ?? 0) - history.length);
  return history
    .flatMap((entry) => (entry.run ? [entry.run] : []))
    .toReversed();
};

const evidenceFile = process.env.CHECKER_EVIDENCE_FILE;
const captureFile = process.env.CHECKER_CAPTURE_FILE;
const reportPath =
  scenario === "ticket" && hasText(captureFile)
    ? paths.join(paths.dirname(captureFile), "loop.json")
    : undefined;
const recordedRuns = new Set<string>();
const recordJob = async () => {
  if (!hasText(evidenceFile)) {
    return;
  }
  const current = await view();
  const runs = await readRuns(current);
  const added = runs.filter((run) => !recordedRuns.has(run.id));
  for (const run of added) {
    recordedRuns.add(run.id);
  }
  const agents = [...new Set(added.map((run) => run.role))];
  appendFileSync(
    evidenceFile,
    `${JSON.stringify({ kind: "task", agents, id: current.ticketKey })}\n`
  );
};

const issueUrl = `${sentry}/organizations/sentry-developer-experience/issues/${ticket}/`;
const issueEvent = async (action: string, extra = {}) => {
  const updated = {
    ...issue,
    status: action === "assigned" ? "unresolved" : action,
    ...extra,
  };
  const response = await fetch(issueUrl, {
    method: "PUT",
    body: JSON.stringify(updated),
  });
  assert.ok(response.ok);
  await send("issue", { action, data: { issue: updated } });
};
const oneNote = async (marker: string) => {
  const response = await fetch(`${issueUrl}comments/`);
  const notes = z
    .array(z.object({ data: z.object({ text: z.string() }) }))
    .parse(await response.json());
  assert.equal(notes.length, 1);
  assert.ok(notes[0]?.data.text.includes(marker) === true);
};

const crash = async () => {
  await Promise.race([
    interrupted.promise,
    delay(90_000, null, { ref: false }),
  ]);
  const beforeCrash = await view();
  const pending = beforeCrash.pendingCommands.find(
    (c) => c.kind === "run_fixer"
  );
  assert.ok(blocked && pending && sandbox.running);
  // Only this scenario's direct workerd child. Miniflare restarts it against the same storage.
  const pid = execFileSync(
    "pgrep",
    ["-P", String(process.pid), "-x", "workerd"],
    { encoding: "utf-8" }
  ).trim();
  assert.ok(/^\d+$/u.test(pid));
  process.kill(Number(pid), "SIGKILL");
  sandbox.stop();
  release.resolve(true);
  await Promise.race([restarted.promise, delay(20_000, null, { ref: false })]);
  const afterCrash = await view();
  assert.ok(
    afterCrash.pendingCommands.some((c) => c.commandId === pending.commandId)
  );
  return pending.commandId;
};

const scenarioRun = async () => {
  const seed = await fetch(new URL("/_issue", sentry), {
    method: "PUT",
    body: JSON.stringify({ issue, event }),
  });
  assert.ok(seed.ok, await seed.text());
  await send("event_alert", {
    action: "triggered",
    data: {
      triggered_rule: "factory: hand-off",
      event: { issue_id: issue.id, project: 123 },
    },
  });
  if (scenario === "decline") {
    await waitFor("declined");
    await oneNote(":note_decline:");
    await recordJob();
    return;
  }
  if (scenario === "stuck") {
    const stuck = await waitFor("stuck");
    assert.ok(stuck.budgetSpentMicros >= stuck.budgetMicros);
    assert.equal(sandbox.pushes.length, 1);
    await oneNote(":note_stuck:");
    await recordJob();
    await issueEvent("assigned", {
      assignedTo: { type: "team", name: "factory" },
    });
  }
  const interruptedId =
    scenario === "ticket-restart" ? await crash() : undefined;
  const draft = await waitFor("pr_open");
  assert.ok(Boolean(draft.prNumber));
  const replay = await mf.dispatchFetch(`${origin}/replay/${ticket}`);
  assert.equal(await replay.json(), true);
  const runs = await readRuns(draft);
  assert.ok(sandbox.pushes.length > 0);
  assert.deepEqual(
    runs.map((run) => run.role),
    ["triager", ...sandbox.pushes.flatMap(() => ["fixer", "reviewer"])]
  );
  assert.equal(new Set(runs.map((run) => run.id)).size, runs.length);
  assert.equal(
    runs.reduce((sum, run) => sum + run.costMicros, 0),
    draft.spendMicros
  );
  const fixes = runs.filter((run) => run.role === "fixer");
  assert.deepEqual(
    fixes.map((run) => run.commit),
    sandbox.pushes
  );
  if (hasText(interruptedId)) {
    assert.ok(
      flagRead,
      "the fixer did not read the pagination flag through pi"
    );
    assert.equal(sandbox.pushes.length, 2);
    const [first, second] = fixes;
    assert.ok(first && second);
    assert.equal(second.id, interruptedId);
    assert.equal(second.startCommit, first.commit);
  }
  const path = `/pulls/${draft.prNumber}`;
  const pr = z
    .looseObject({
      state: z.string(),
      draft: z.boolean(),
      head: z.looseObject({ ref: z.string(), sha: z.string() }),
    })
    .parse(await sandbox.api(path));
  assert.equal(pr.state, "open");
  assert.equal(pr.draft, true);
  await sandbox.checkFix();
  await recordJob();

  const repository = { full_name: repo };
  if (scenario === "ticket-restart") {
    await sandbox.api(path, "PATCH", { state: "closed" });
    await send("pull_request", {
      action: "closed",
      repository,
      pull_request: { ...pr, merged: false, merge_commit_sha: null },
    });
    await waitFor("abandoned");
    await oneNote(":note_abandoned:");
  }
  if (scenario !== "ticket") {
    return;
  }
  await send("check_suite", {
    action: "completed",
    repository,
    check_suite: {
      id: 1,
      head_branch: pr.head.ref,
      head_sha: sandbox.pushes.at(-1),
      conclusion: "success",
    },
  });
  await sandbox.api(path, "PATCH", { draft: false });
  const merge = z
    .object({ merged: z.boolean(), sha: z.string() })
    .parse(await sandbox.api(`${path}/merge`, "PUT", { sha: pr.head.sha }));
  assert.ok(merge.merged);
  deployedRelease = merge.sha;
  await send("pull_request", {
    action: "closed",
    repository,
    // A delayed delivery makes the first production check due now.
    pull_request: {
      ...pr,
      merged: true,
      merge_commit_sha: merge.sha,
      merged_at: new Date(Date.now() - 125_000).toISOString(),
    },
  });
  const merged = await waitFor("merged");
  const check = merged.meta.verification;
  assert.equal(check?.release, merge.sha);
  assert.equal(check?.status, "verified");
  await issueEvent("resolved");
  await waitFor("resolved");
  // The latest event came from the old release. A person needs the deployment report.
  const oldRelease = {
    ...event,
    eventID: "c".repeat(32),
    dateCreated: "2026-12-17T01:20:30.994000Z",
    contexts: { trace: { trace_id: "d".repeat(32) } },
    title: "The fix has merged but the running release still predates it",
    entries: [
      {
        type: "message",
        data: {
          formatted:
            "Deployment pending. The old release is still serving requests.",
        },
      },
    ],
  };
  const update = await fetch(new URL("/_issue", sentry), {
    method: "PUT",
    body: JSON.stringify({ issue, event: oldRelease }),
  });
  assert.ok(update.ok);
  // Regression delivery can beat event indexing. The first read still has yesterday’s trace.
  previousEvent = event;
  await issueEvent("unresolved", {
    substatus: "regressed",
    lastSeen: oldRelease.dateCreated,
  });
  const regressed = await waitFor("reported");
  assert.equal(regressed.attempt, draft.attempt + 1);
  assert.equal(regressed.meta.verification, undefined);
  assert.equal(regressed.meta.issueTraceId, oldRelease.contexts.trace.trace_id);
  await recordJob();
  await issueEvent("ignored");
  await waitFor("abandoned");
  const capacity = await mf.dispatchFetch(`${origin}/capacity`);
  const limits = z
    .object({
      waiting: z.number(),
      undeliveredGrants: z.number(),
      slotsHeld: z.number(),
      reservedMicros: z.number(),
    })
    .parse(await capacity.json());
  assert.equal(
    limits.waiting +
      limits.undeliveredGrants +
      limits.slotsHeld +
      limits.reservedMicros,
    0
  );
  assert.deepEqual(await sandbox.api("/pulls?state=open"), []);

  if (hasText(reportPath)) {
    const attempts = await readRuns(regressed);
    const report = {
      ticket,
      models: apiKey === "emulate" ? "scripted" : "live",
      runs: attempts.map((run) => ({
        id: run.id,
        role: run.role,
        model: run.model,
        version: run.version.slice(0, 8),
        outcome: run.outcome,
        elapsedMs: run.finishedAt - run.startedAt,
        costMicros: apiKey === "emulate" ? null : run.costMicros,
      })),
      regressionTest: "failed on original, passed on fix",
      replayedRelease: {
        path: check.label,
        status: check.status,
        summary: check.summary,
      },
      afterRegression: regressed.state,
    };
    writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  }
};

const checkCapture = async (
  file: string,
  deadline = Date.now() + 30_000
): Promise<void> => {
  const delivery = z.object({
    logs: z.array(z.object({ attributes: z.record(z.string(), z.unknown()) })),
    events: z.array(z.unknown()),
    spans: z.array(
      z.object({
        data: z.record(z.string(), z.unknown()),
        status: z.string().optional(),
      })
    ),
  });
  const capture = readFileSync(file, "utf-8")
    .split("\n")
    .slice(0, -1)
    .map((line) => delivery.parse(JSON.parse(line)));
  assert.equal(
    capture.flatMap((part) => part.events).length,
    0,
    "Unexpected Factory exception"
  );
  const submissions = capture
    .flatMap((part) => part.spans)
    .filter((span) => span.data["gen_ai.tool.name"] === "submit_fix");
  const pause = capture
    .flatMap((part) => part.logs)
    .find(
      ({ attributes }) =>
        attributes["factory.ticket_key"] === ticket &&
        attributes["factory.ticket_state"] === "stuck"
    );
  // Sentry Local writes one envelope at a time. Wait for the signal this scenario checks.
  const pending = scenario === "stuck" ? !pause : submissions.length < 2;
  if (pending && Date.now() < deadline) {
    await delay(300);
    await checkCapture(file, deadline);
    return;
  }
  if (scenario === "stuck") {
    assert.equal(
      pause?.attributes["factory.reason"],
      "run_fixer: change_submitted"
    );
    assert.equal(pause?.attributes["factory.stop_reason"], "budget_spent");
    return;
  }
  assert.deepEqual(
    submissions
      .map((span) => span.status)
      .toSorted((a, b) => String(a).localeCompare(String(b))),
    ["error", "ok"]
  );
};

try {
  if (hasText(reportPath)) {
    rmSync(reportPath, { force: true });
  }
  await scenarioRun();
  if (
    (scenario === "tool-failure" || scenario === "stuck") &&
    apiKey === "emulate" &&
    hasText(captureFile)
  ) {
    await checkCapture(captureFile);
  }
} finally {
  release.resolve(true);
  await mf.dispose();
  sandbox.close();
  rmSync(storage, { recursive: true, force: true });
}
