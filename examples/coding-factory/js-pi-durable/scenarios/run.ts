import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHmac, generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { convertV4MiniflareOptions, Miniflare, Response } from "miniflare";
import { build } from "vite";

import type { ActivityPage } from "../src/core/factory-screen.ts";
import type { CapacityView } from "../src/runtime/capacity-object.ts";
import type { TicketView } from "../src/runtime/ticket-object.ts";
import { Docker, repo } from "./docker.ts";

const scenario = process.argv[2];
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
function local(name: string) {
  const url = process.env[name];
  assert(
    url && new URL(url).hostname === "127.0.0.1",
    `Run with the checker to supply ${name}`
  );
  return url;
}
const sentry = local("SENTRY_API_BASE_URL");
const github = local("GITHUB_API_BASE_URL");
const models = local("MODEL_BASE_URL");
const dsn = local("SENTRY_DSN");
const event = {
  title: issue.title,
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
    resolve: { conditions: ["workerd", "worker", "browser", "module"] },
  },
  build: {
    ssr: "scenarios/worker.ts",
    write: false,
    target: "esnext",
    rollupOptions: {
      external: [/^cloudflare:/, /^node:/],
      output: { codeSplitting: false },
    },
  },
});
assert("output" in bundle);
const chunk = bundle.output[0];
assert(chunk.type === "chunk");
const sandbox = new Docker(github);
const storage = mkdtempSync(join(tmpdir(), "factory-"));
const interrupted = Promise.withResolvers<void>();
const release = Promise.withResolvers<void>();
const restarted = Promise.withResolvers<void>();
let blocked = false;
let flagRead = false;
function start() {
  return new Miniflare(
    convertV4MiniflareOptions({
      unsafeHandleRuntimeRestart: () => restarted.resolve(),
      modules: true,
      script: chunk.code,
      compatibilityDate: "2026-11-15",
      compatibilityFlags: ["nodejs_compat"],
      cf: false,
      resourcePersistencePath: storage,
      bindings: {
        SCENARIO: scenario!,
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
        OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY!,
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
        assert(
          [sentry, github, models, dsn].some(
            (api) => new URL(api).origin === url.origin
          ),
          url.origin
        );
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
          !flagRead &&
          url.origin === models
        ) {
          const { messages } = (await request.clone().json()) as {
            messages: { role: string; content: string }[];
          };
          flagRead = messages.some(
            (message) =>
              message.role === "tool" && message.content === "enabled"
          );
        }
        if (
          scenario === "ticket-restart" &&
          !blocked &&
          url.origin === models &&
          sandbox.pushes.length === 1 &&
          ((await request.clone().json()) as { model: string }).model.includes(
            "sonnet"
          )
        ) {
          blocked = true;
          interrupted.resolve();
          await release.promise;
          return new Response(null, { status: 503 });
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
        }).catch((error) => {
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
}
const mf = start();

async function send(resource: string, payload: unknown) {
  const body = JSON.stringify(payload);
  const service =
    resource === "pull_request" || resource === "check_suite"
      ? "github"
      : "sentry";
  const signature = createHmac("sha256", service).update(body).digest("hex");
  const response = await mf.dispatchFetch(origin + "/api/webhooks/" + service, {
    method: "POST",
    body,
    headers:
      service === "github"
        ? {
            "x-github-delivery": randomUUID(),
            "x-github-event": resource,
            "x-hub-signature-256": "sha256=" + signature,
          }
        : {
            "request-id": randomUUID(),
            "sentry-hook-resource": resource,
            "sentry-hook-signature": signature,
          },
  });
  assert.equal(response.status, 204, await response.text());
}

async function view() {
  return (
    await mf.dispatchFetch(origin + "/ticket/" + ticket)
  ).json() as Promise<TicketView>;
}
async function waitFor(state: string) {
  const until = Date.now() + 300_000;
  let previous = "";
  for (;;) {
    const current = await view();
    const where = [
      current.state,
      ...current.pendingCommands.map((e) => e.kind + "/" + e.retries),
    ].join(" ");
    if (where !== previous) {
      console.log(where, current.spendMicros, current.stuckReason ?? "");
    }
    previous = where;
    if (!current.pendingCommands.length && current.state === state) {
      return current;
    }
    const ended = ["stuck", "declined", "reported", "abandoned"].includes(
      current.state
    );
    assert(
      Date.now() < until && (!ended || current.pendingCommands.length > 0),
      `Expected ${state}, got ${where}: ${current.stuckReason ?? ""}`
    );
    await delay(300);
  }
}

const issueUrl =
  sentry + "/organizations/sentry-developer-experience/issues/" + ticket + "/";
async function issueEvent(action: string, extra = {}) {
  const updated = {
    ...issue,
    status: action === "assigned" ? "unresolved" : action,
    ...extra,
  };
  const response = await fetch(issueUrl, {
    method: "PUT",
    body: JSON.stringify(updated),
  });
  assert(response.ok);
  await send("issue", { action, data: { issue: updated } });
}
async function oneNote(marker: string) {
  const notes = (await (await fetch(issueUrl + "comments/")).json()) as {
    data: { text: string };
  }[];
  assert.equal(notes.length, 1);
  assert(notes[0]!.data.text.includes(marker));
}

async function crash() {
  await Promise.race([
    interrupted.promise,
    delay(90_000, null, { ref: false }),
  ]);
  const pending = (await view()).pendingCommands.find(
    (c) => c.kind === "run_fixer"
  );
  assert(blocked && pending && sandbox.running);
  // Only this scenario's direct workerd child. Miniflare restarts it against the same storage.
  const pid = execFileSync(
    "pgrep",
    ["-P", String(process.pid), "-x", "workerd"],
    { encoding: "utf-8" }
  ).trim();
  assert(/^\d+$/.test(pid));
  process.kill(Number(pid), "SIGKILL");
  sandbox.stop();
  release.resolve();
  await Promise.race([restarted.promise, delay(20_000, null, { ref: false })]);
  assert(
    (await view()).pendingCommands.some(
      (c) => c.commandId === pending.commandId
    )
  );
  return pending.commandId;
}

async function scenarioRun() {
  const seed = await fetch(new URL("/_issue", sentry), {
    method: "PUT",
    body: JSON.stringify({ issue, event }),
  });
  assert(seed.ok, await seed.text());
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
    return;
  }
  if (scenario === "stuck") {
    const stuck = await waitFor("stuck");
    assert(stuck.budgetSpentMicros >= stuck.budgetMicros);
    assert.equal(sandbox.pushes.length, 1);
    await oneNote(":note_stuck:");
    await issueEvent("assigned", {
      assignedTo: { type: "team", name: "factory" },
    });
  }
  const interruptedId =
    scenario === "ticket-restart" ? await crash() : undefined;
  const draft = await waitFor("pr_open");
  assert(draft.prNumber);
  assert.equal(
    await (await mf.dispatchFetch(origin + "/replay/" + ticket)).json(),
    true
  );
  const history = [...(draft.meta.activity ?? [])];
  let remaining = (draft.meta.activityCount ?? 0) - history.length;
  while (remaining > 0) {
    const response = await mf.dispatchFetch(
      origin + "/activity/" + ticket + "?before=" + (remaining + 1)
    );
    const page = (await response.json()) as ActivityPage;
    assert(page.entries.length > 0);
    history.push(...page.entries);
    remaining -= page.entries.length;
  }
  const runs = history
    .flatMap((entry) => (entry.run ? [entry.run] : []))
    .reverse();
  assert(sandbox.pushes.length > 0);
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
  if (interruptedId) {
    assert(flagRead, "the fixer did not read the pagination flag through pi");
    assert.equal(sandbox.pushes.length, 2);
    assert.equal(fixes[1]!.id, interruptedId);
    assert.equal(fixes[1]!.startCommit, fixes[0]!.commit);
  }
  const path = "/pulls/" + draft.prNumber;
  const pr = await sandbox.api(path);
  assert.equal(pr.state, "open");
  assert.equal(pr.draft, true);
  sandbox.checkFix();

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
  const merge = await sandbox.api(path + "/merge", "PUT", { sha: pr.head.sha });
  assert(merge.merged);
  await send("pull_request", {
    action: "closed",
    repository,
    pull_request: { ...pr, merged: true, merge_commit_sha: merge.sha },
  });
  await waitFor("merged");
  await issueEvent("resolved");
  await waitFor("resolved");
  // The latest event came from the old release. A person needs the deployment report.
  const oldRelease = {
    ...event,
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
  assert(update.ok);
  await issueEvent("unresolved", { substatus: "regressed" });
  const regressed = await waitFor("reported");
  assert.equal(regressed.attempt, draft.attempt + 1);
  await issueEvent("ignored");
  await waitFor("abandoned");
  const limits = (await (
    await mf.dispatchFetch(origin + "/capacity")
  ).json()) as CapacityView;
  assert.equal(
    limits.waiting +
      limits.undeliveredGrants +
      limits.slotsHeld +
      limits.reservedMicros,
    0
  );
  assert.deepEqual(await sandbox.api("/pulls?state=open"), []);
}

try {
  await scenarioRun();
} finally {
  release.resolve();
  await mf.dispose();
  sandbox.close();
  rmSync(storage, { recursive: true, force: true });
}
