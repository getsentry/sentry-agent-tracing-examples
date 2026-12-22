import { createHmac, generateKeyPairSync } from "node:crypto";
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
  appendFileSync,
} from "node:fs";
import os from "node:os";
import filePath from "node:path";

import * as Schema from "effect/Schema";
import { build } from "esbuild";
import { convertV4MiniflareOptions, Miniflare, Response } from "miniflare";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { z } from "zod";

import {
  workerDefines,
  readFactory,
  exportFactory,
} from "../../infra/definition.ts";
import { factoryReview, pagination } from "../../reference.ts";
import agentTrace from "../adapters/fixtures/agent-trace.json" with { type: "json" };
// Recorded fixture stack and tags with a missing source line and tag value added.
import bookException from "../adapters/fixtures/book-exception.json" with { type: "json" };
// Redacted Sentry occurrence, incident lookup and Explore response. Vary the signal
// and reading below. The signed alert envelope follows Sentry's workflow serializer.
import monitor from "../adapters/fixtures/monitor.json" with { type: "json" };
import pages from "../adapters/fixtures/pages.json" with { type: "json" };
import { FactoryScreenSchema } from "../core/factory-screen.ts";
import { VerificationSchema } from "../core/production.ts";
import { stuckMonitor } from "../core/stuck-monitor.ts";
import { readTicket } from "../testing/read-ticket.ts";
import { required } from "../testing/required.ts";
import { triage } from "../testing/triage.ts";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const bundle = async (root?: string) => {
  const buildResult = await build({
    define: workerDefines(readFactory(root).program),
    entryPoints: ["src/runtime/fixtures/monitor-worker.ts"],
    bundle: true,
    write: false,
    format: "esm",
    conditions: ["factory-scenario", "workerd", "worker", "browser"],
    external: ["cloudflare:*", "node:*"],
  });
  return required(buildResult.outputFiles[0]).text;
};
let script: string;
let reportOnly: string;
const tmp = mkdtempSync(filePath.join(os.tmpdir(), "factory-"));
const target = filePath.join(tmp, "import");
beforeAll(async () => {
  script = await bundle();
  exportFactory(target);
  const file = filePath.join(target, "factory.yaml");
  const yaml = readFileSync(file, "utf-8");
  writeFileSync(
    file,
    yaml
      .replace("anthropic/claude-haiku-5.5", "anthropic/claude-sonnet-5.5")
      .replace(
        "stage: change, when: instrument",
        "stage: end, when: instrument"
      )
  );
  appendFileSync(
    filePath.join(target, "workers/triager/skills/classify-evidence/SKILL.md"),
    "\nCite the alert threshold.\n"
  );
  reportOnly = await bundle(target);
});
afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

test("an imported blueprint cannot send a change straight to a draft", () => {
  const file = filePath.join(target, "factory.yaml");
  writeFileSync(
    file,
    readFileSync(file, "utf-8").replace("to: check", "to: end")
  );
  expect(() => readFactory(target)).toThrow(/review/u);
});

const stopped = ["A", "A", "B", "C"].map((id, index) => ({
  "factory.ticket_key": `APP-${id}`,
  "factory.reason":
    index === 0
      ? "run_fixer: change_submitted"
      : "run_fixer: command_needs_you - private detail",
  "factory.stop_reason": index === 0 ? "budget_spent" : null,
  trace: String(index + 1).repeat(32),
}));

const monitorCase = (
  eventType: string,
  signal: string,
  fixing: boolean,
  value: number | null
) => {
  const review = fixing && signal === "logs";
  const project = review
    ? required(factoryReview.source.projects[0])
    : pagination.project;
  const repo = review
    ? required(factoryReview.forge.repos[0])
    : pagination.repo;
  const issue = {
    id: "987",
    shortId: "BOOKS-4",
    title: review ? stuckMonitor.name : "Catalog activity",
    project: { slug: project },
    status: "unresolved",
  };
  const upgrade = signal === "logs" && !review;
  const reading = structuredClone(monitor.occurrence);
  const query = required(reading.evidenceData.dataSources[0]).queryObj
    .snubaQuery;
  query.eventTypes = [eventType];
  if (review) {
    Object.assign(query, {
      query: stuckMonitor.query,
      aggregate: stuckMonitor.aggregate,
      environment: null,
    });
    required(reading.evidenceData.conditions[0]).comparison =
      stuckMonitor.threshold;
  }
  const privateFilter = query.query;
  const latest = {
    occurrence: {
      ...reading,
      evidenceData: {
        ...reading.evidenceData,
        value: upgrade ? { value } : value,
      },
    },
    ...(fixing && !review ? bookException : { entries: [] }),
  };
  return { review, project, repo, issue, upgrade, privateFilter, latest };
};

const origin = "https://factory.test";
const factoryProject = required(factoryReview.source.projects[0]);
const factoryRepo = required(factoryReview.forge.repos[0]);
const runObservation = "Triage skipped an available signal.";

const reviewEvidence = (pathname: string, searchParams: URLSearchParams) => {
  if (pathname === "/oauth/token/") {
    return Response.json({
      access_token: "offline",
      user: { id: "42" },
    });
  }
  if (pathname === "/api/0/organizations/sentry-developer-experience/") {
    return Response.json({ slug: "sentry-developer-experience" });
  }
  if (
    pathname.endsWith("/events/") &&
    searchParams.get("dataset") === "spans" &&
    searchParams.get("project") === factoryProject
  ) {
    const query = searchParams.get("query");
    if (
      query === `trace:${agentTrace.agent.trace} span.op:gen_ai.execute_tool`
    ) {
      return Response.json({ data: [agentTrace.tool] });
    }
    const run = required(
      query?.match(
        /^span\.op:gen_ai\.invoke_agent factory\.run_id:"(?<id>BOOKS-4:a1:triager:\d+)" gen_ai\.conversation\.id:"BOOKS-4"$/u
      )?.groups?.id
    );
    return Response.json({
      data: [
        {
          ...agentTrace.agent,
          "gen_ai.conversation.id": "BOOKS-4",
          "factory.run_id": run,
        },
      ],
    });
  }

  return null;
};

const reviewRun = async (
  instance: Miniflare,
  ticket: string,
  prompts: readonly string[],
  verdict: "fix" | "report"
) => {
  const earlier = prompts.length;
  const api = `${origin}/api/factory`;
  const get = (path: string, cookie = "") =>
    instance.dispatchFetch(api + path, {
      headers: { cookie },
      redirect: "manual",
    });
  const start = await get("/sign-in");
  const state = new URL(
    required(start.headers.get("location"))
  ).searchParams.get("state");
  const back = await get(
    `/callback?code=operator&state=${state}`,
    required(start.headers.get("set-cookie")).split(";")[0]
  );
  const session = required(
    back.headers
      .getSetCookie()
      .find((header) => header.startsWith("__Host-factory-session="))
      ?.split(";")[0]
  );
  const board = async () => {
    const response = await get("", session);
    return Schema.decodeUnknownSync(FactoryScreenSchema.cases.Floor)(
      await response.json()
    );
  };
  const first = await board();
  const original = required(first.tickets.find((item) => item.key === ticket));
  expect(original.reviewBudget).toBe("$5");
  const run = required(
    original.activity.find((entry) => entry.run?.role === "triager")?.run
  );
  const submit = () =>
    instance.dispatchFetch(`${api}/review`, {
      method: "POST",
      headers: {
        cookie: session,
        origin,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        ticket,
        run: run.id,
        observation: runObservation,
      }).toString(),
      redirect: "manual",
    });
  const key = `trace:${agentTrace.agent.trace}`;
  const attempts = await Promise.all([submit(), submit()]);
  for (const response of attempts) {
    expect(response.headers.get("location")).toBe(
      `/?ticket=${encodeURIComponent(key)}`
    );
  }
  const review = await vi.waitUntil(
    async () => {
      const current = await board();
      const item = current.tickets.find((row) => row.key === key);
      if (item?.state === "stuck") {
        throw new Error(item.reason);
      }
      return item?.pull || item?.state === "reported" ? item : undefined;
    },
    { timeout: 25_000, interval: 100 }
  );
  expect(prompts).toHaveLength(earlier + (verdict === "fix" ? 3 : 1));
  for (const prompt of prompts.slice(earlier)) {
    // A commit that says "Fix <key>" would resolve the application's issue.
    expect(prompt).not.toContain(ticket);
    expect(prompt).toContain(runObservation);
    expect(prompt).toContain(agentTrace.agent.trace);
    expect(prompt).toContain("submit_triage");
  }
  expect(review.reviewBudget).toBeUndefined();
  if (verdict === "fix") {
    expect(review.pull?.repo).toBe(factoryRepo);
  } else {
    expect(review.reviewNote).toContain("Check traffic at the origin.");
  }
  const last = await board();
  expect(last.tickets.find((item) => item.key === ticket)).toEqual(original);
};

test.each([
  { eventType: "trace_item_log", signal: "logs", verdict: "fix", value: 3 },
  { eventType: "trace_item_span", signal: "spans", verdict: "fix", value: 121 },
  {
    eventType: "trace_item_span",
    signal: "spans",
    verdict: "instrument",
    value: 121,
  },
  { eventType: "trace_item_log", signal: "logs", verdict: "report", value: 0 },
  {
    eventType: "trace_item_metric",
    signal: "metrics",
    verdict: "report",
    value: null,
  },
])(
  "$signal monitor reaches $verdict and replays without side effects",
  async ({ eventType, signal, verdict, value }) => {
    const instrument = verdict === "instrument";
    const fixing = verdict === "fix";
    const { review, project, repo, issue, upgrade, privateFilter, latest } =
      monitorCase(eventType, signal, fixing, value);
    const release = "a".repeat(40);
    const mergedAt = new Date(Date.now() - 60_000).toISOString();
    let observations: typeof pages.fix | undefined = [];
    const notes: string[] = [];
    const issueWrites: string[] = [];
    const drafts: { title: string; body: string; draft: boolean }[] = [];
    const prompts: string[] = [];
    const identifiers: string[] = [];
    const trends: URLSearchParams[] = [];
    let sourceAvailable = false;
    const newDetection = latest.occurrence.detectionTime + 86_400;
    let latestReads = 0;
    const instance = new Miniflare(
      convertV4MiniflareOptions({
        script: signal === "metrics" ? reportOnly : script,
        modules: true,
        cf: false,
        compatibilityDate: "2026-11-15",
        compatibilityFlags: ["nodejs_compat"],
        durableObjects: {
          TICKET: { className: "InspectableTicket", useSQLite: true },
          CAPACITY: "CapacityObject",
          INBOX: "IssueInboxObject",
          TRIAGER: { className: "TriagerAgent", useSQLite: true },
          FIXER: "Checkout",
          REVIEWER: "Checkout",
          SANDBOX: "Checkout",
        },
        bindings: {
          CHECKOUT_URL: "https://checkout.test/run",
          FACTORY_STAGE: "prod",
          FACTORY_TEAM_SLUG: "factory",
          FACTORY_PROJECTS: JSON.stringify({
            "123": project,
            "234": factoryProject,
          }),
          FACTORY_ORIGIN: origin,
          FACTORY_OPERATOR_ID: "42",
          SENTRY_OAUTH_CLIENT_ID: "test",
          SENTRY_OAUTH_CLIENT_SECRET: "offline",
          SENTRY_INTERNAL_TOKEN: "offline",
          SENTRY_WEBHOOK_SECRET: "offline",
          OPENROUTER_API_KEY: "offline",
          GITHUB_APP_ID: "1",
          GITHUB_WEBHOOK_SECRET: "offline",
          GITHUB_APP_PRIVATE_KEY: privateKey
            .export({ format: "pem", type: "pkcs1" })
            .toString(),
        },
        async outboundService(request) {
          const { hostname, pathname, searchParams } = new URL(request.url);
          const pageCounts = (): Response => {
            if (
              searchParams.getAll("field").join(",") !==
                "books.page,books.outcome,count()" ||
              searchParams.get("start") !== mergedAt ||
              searchParams.get("project") !== project ||
              searchParams.get("environment") !== "production" ||
              searchParams.get("query") !==
                `span.op:books.page release:"${release}"`
            ) {
              return new Response(null, { status: 400 });
            }
            return observations
              ? Response.json({ data: observations })
              : new Response(null, { status: 503 });
          };
          const sentryRequest = async (): Promise<Response | null> => {
            if (pathname.endsWith("/incident-groupopenperiod/")) {
              identifiers.push(
                required(searchParams.get("incident_identifier"))
              );
              return Response.json(monitor.period);
            }
            if (pathname.endsWith("/issues/987/")) {
              return Response.json(issue);
            }
            if (pathname.includes("/shortids/")) {
              return Response.json({ group: issue });
            }
            if (pathname.endsWith("/events/latest/")) {
              // On regression Sentry returned the preceding incident until the new one was indexed.
              latestReads += 1;
              if (signal === "metrics" && latestReads > 2) {
                latest.occurrence.detectionTime = newDetection;
              }
              return Response.json(latest);
            }

            if (
              pathname ===
                `/api/0/projects/sentry-developer-experience/${project}/stacktrace-link/` &&
              searchParams.get("file") === "books.js"
            ) {
              if (!sourceAvailable) {
                sourceAvailable = true;
                return new Response(null, { status: 503 });
              }
              return Response.json({
                config: { repoName: repo, provider: { key: "github" } },
                sourcePath: "src/books.ts",
                sourceUrl: `https://github.com/${repo}/blob/main/src/books.ts`,
                error: null,
              });
            }
            if (pathname.endsWith("/events/")) {
              if (review) {
                expect(Object.fromEntries(searchParams)).toMatchObject({
                  dataset: "logs",
                  query: stuckMonitor.query,
                  project,
                  start: "2026-12-15T02:36:44.518Z",
                  end: "2026-12-15T03:36:44.518Z",
                });
                const fields = searchParams.getAll("field");
                if (!fields.includes("timestamp")) {
                  return new Response(null, { status: 400 });
                }
                expect(fields).toContain("factory.stop_reason");
                return Response.json({ data: stopped });
              }
              return pageCounts();
            }
            if (pathname.endsWith("/events-timeseries/")) {
              trends.push(searchParams);
              return value === null
                ? new Response(null, { status: 403 })
                : Response.json(monitor.trend);
            }
            if (pathname.endsWith("/factory/")) {
              return Response.json({ id: "2", slug: "factory" });
            }
            if (request.method === "PUT") {
              issueWrites.push(pathname);
              return Response.json(issue);
            }
            if (pathname.endsWith("/comments/")) {
              if (request.method === "POST") {
                notes.push(
                  z.object({ text: z.string() }).parse(await request.json())
                    .text
                );
              }
              return Response.json([]);
            }
            return null;
          };

          const sentryResponse =
            reviewEvidence(pathname, searchParams) ?? (await sentryRequest());
          if (sentryResponse) {
            return sentryResponse;
          }
          const triageReply = async () => {
            prompts.push(await request.text());
            if (fixing) {
              // Regression from the deployed ticket. An unconstrained answer ended the run without a submission.
              const choice = z
                .object({
                  tool_choice: z
                    .object({ function: z.object({ name: z.string() }) })
                    .optional(),
                })
                .parse(JSON.parse(required(prompts[0]))).tool_choice;
              if (choice?.function?.name !== "submit_triage") {
                const chunk = {
                  id: "response",
                  choices: [
                    {
                      index: 0,
                      delta: {
                        role: "assistant",
                        content: "The loop reads past the end.",
                      },
                      finish_reason: "stop",
                    },
                  ],
                };
                return new Response(
                  `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`,
                  { headers: { "content-type": "text/event-stream" } }
                );
              }
              return triage({
                verdict,
                targetRepo: required(prompts.at(-1)).includes(runObservation)
                  ? factoryRepo
                  : repo,
                summary: review
                  ? "Check the commit before submission"
                  : "Fix pagination",
                rootCauseHypothesis: review
                  ? "Premature submission"
                  : "Loop reads too far",
              });
            }
            if (signal === "metrics") {
              return triage({
                verdict: "instrument",
                summary: "Check traffic at the origin.",
                targetRepo: repo,
                missingSignal: "trace",
              });
            }
            return triage(
              instrument
                ? {
                    verdict,
                    summary: "Add a span around catalog lookup",
                    targetRepo: repo,
                    missingSignal: "trace",
                  }
                : {
                    verdict,
                    summary: "No single code cause",
                    findings: "Check traffic at the origin.",
                  }
            );
          };

          if (pathname.endsWith("/chat/completions")) {
            return await triageReply();
          }
          if (hostname === "checkout.test") {
            const input = z
              .object({ commandId: z.string(), prompt: z.string() })
              .parse(await request.json());
            prompts.push(input.prompt);
            const result = input.commandId.includes(":fixer:")
              ? { outcome: "change_submitted", commitSha: "sha1" }
              : {
                  decision: "passed",
                  prTitle: review ? "Check the commit" : "Add a catalog span",
                  prSummary: review
                    ? "Change the fixer prompt"
                    : "Fixes BOOKS-4",
                };
            return Response.json({ status: "done", costMicros: 5000, result });
          }
          if (pathname.endsWith("/installation")) {
            return Response.json({ id: 2 });
          }
          if (pathname.endsWith("/access_tokens")) {
            return Response.json({ token: "test", expires_at: "2030-01-01" });
          }
          if (pathname.endsWith("/pulls")) {
            if (request.method === "GET") {
              return Response.json([]);
            }
            const draft = z
              .object({
                head: z.string(),
                title: z.string(),
                body: z.string(),
                draft: z.boolean(),
              })
              .parse(await request.json());
            const draftRepo = draft.head.startsWith("factory/trace/")
              ? factoryRepo
              : repo;
            expect(pathname).toBe(`/repos/${draftRepo}/pulls`);
            drafts.push(draft);
            return Response.json({
              number: 7,
              state: "open",
              html_url: "https://forge.test/draft",
              head: { ref: draft.head, repo: { full_name: draftRepo } },
            });
          }
          if (pathname.endsWith(repo) || pathname.endsWith(factoryRepo)) {
            return Response.json({ default_branch: "main" });
          }
          return new Response(`Unexpected request ${pathname}`, {
            status: 400,
          });
        },
      })
    );
    const fetch = (path: string) =>
      instance.dispatchFetch(`https://factory.test${path}`);
    const deliver = async (
      resource: string,
      requestId: string,
      data: unknown
    ) => {
      const body = JSON.stringify(data);
      const headers = {
        "sentry-hook-signature": createHmac("sha256", "offline")
          .update(body)
          .digest("hex"),
        "sentry-hook-resource": resource,
        "request-id": requestId,
      };
      const response = await instance.dispatchFetch(
        "https://factory.test/api/webhooks/sentry",
        { method: "POST", body, headers }
      );
      expect(response.status).toBe(204);
    };
    const alert = (action: "critical" | "resolved") =>
      deliver("metric_alert", action, {
        action,
        data: {
          metric_alert: {
            id: monitor.period.incidentId,
            identifier: monitor.period.incidentIdentifier,
            projects: [project],
            alert_rule: { name: issue.title },
          },
        },
      });
    try {
      if (upgrade) {
        await fetch("/upgrade");
      } else {
        await alert("critical");
        // Repeat delivery.
        await alert("critical");
      }
      const settled = (attempt: number) =>
        vi.waitUntil(
          async () => {
            const response = await fetch("/view");
            const view = readTicket(await response.json());
            if (view.state === "stuck") {
              throw new Error(view.stuckReason);
            }
            return view.attempt === attempt &&
              view.pendingCommands.length === 0 &&
              view.state !== "waiting"
              ? view
              : undefined;
          },
          { interval: 100, timeout: 35_000 }
        );
      const ticket = await settled(1);
      expect(ticket.state).toBe(instrument || fixing ? "pr_open" : "reported");
      if (review) {
        expect(drafts).toHaveLength(1);
        const draft = required(drafts[0]);
        expect(draft.draft).toBe(true);
        expect(draft.body).not.toContain("Fixes BOOKS-4");
        expect(prompts).toHaveLength(3);
        for (const text of [...prompts, draft.body]) {
          for (const index of [0, 2, 3]) {
            expect(text).toContain(required(stopped[index]).trace);
          }
          expect(text).not.toContain(required(stopped[1]).trace);
          expect(text).toContain(
            "budget_spent after run_fixer: change_submitted"
          );
          expect(text).toContain("run_fixer: command_needs_you");
          expect(text).not.toContain("private detail");
        }
        const repeated = await fetch("/replay");
        expect(await repeated.json()).toBe(true);
        return;
      }
      expect(ticket.meta.monitor).toMatchObject({
        value,
        signal,
        windowSeconds: 3600,
        detectedAt: "2026-12-15T03:36:44.518Z",
        conditions: [{ type: "gt", comparison: 100 }],
      });
      expect(JSON.stringify(ticket)).not.toContain(privateFilter);
      expect(identifiers).toEqual(upgrade ? [] : ["222"]);
      expect(trends.map((params) => Object.fromEntries(params))).toMatchObject([
        {
          project,
          environment: "production",
          query: privateFilter,
          dataset: signal === "metrics" ? "tracemetrics" : signal,
          start: "2026-12-14T21:00:00.000Z",
          end: "2026-12-15T03:00:00.000Z",
          interval: "3600",
          yAxis: "count()",
        },
      ]);
      expect(prompts[0]).toContain(privateFilter);
      if (fixing) {
        expect(prompts[0]).toContain("listBooks");
        expect(prompts[0]).toContain("src/books.ts");
        expect(prompts[1]).toContain("src/books.ts");
        expect(prompts[0]).toMatch(/21:\s+return \{ id: book\.id/u);
        expect(prompts[1]).toMatch(/"environment"\s*:\s*"fixture"/u);
      }
      if (value === null) {
        expect(ticket.meta.missing).toContain("trend");
      } else {
        // First of six full intervals.
        expect(prompts[0]).toContain("1797282000000");
        // Sentry also returns a point past the end.
        expect(prompts[0]).not.toContain("1797303600000");
      }
      if (upgrade) {
        expect(ticket.budgetMicros).toBe(4_200_000);
        const board = await fetch("/tickets");
        expect(await board.json()).toMatchObject([
          { total: 4, ticketKeys: ["BOOKS-4", "BOOKS-3"], waiting: 1 },
          { total: 4, ticketKeys: ["BOOKS-1", "linear:ENG-2"] },
        ]);
        const oldest = await fetch("/oldest");
        expect(await oldest.json()).toMatchObject({
          entries: [{ at: 83 }, { at: 82 }, { at: 81 }],
        });
      }
      const replay = await fetch("/replay");
      expect(await replay.json()).toBe(true);
      expect(prompts).toHaveLength(instrument || fixing ? 3 : 1);
      if (fixing) {
        expect(required(drafts[0]).body).toContain(pagination.instructions);
        const repository = { full_name: repo };
        const body = JSON.stringify({
          action: "closed",
          repository,
          pull_request: {
            number: 7,
            merged: true,
            merged_at: mergedAt,
            merge_commit_sha: release,
            head: { ref: "factory/BOOKS-4", repo: repository },
          },
        });
        const response = await instance.dispatchFetch(
          "https://factory.test/api/webhooks/github",
          {
            method: "POST",
            body,
            headers: {
              "x-github-event": "pull_request",
              "x-github-delivery": "merged",
              "x-hub-signature-256": `sha256=${createHmac("sha256", "offline")
                .update(body)
                .digest("hex")}`,
            },
          }
        );
        expect(response.status).toBe(204);
        await vi.waitUntil(
          async () => {
            const mergedView = await fetch("/view");
            const view = readTicket(await mergedView.json());
            return (
              view.state === "merged" &&
              !view.pendingCommands.length &&
              view.alarm
            );
          },
          { interval: 100, timeout: 10_000 }
        );
        const observe = async () => {
          const observation = await fetch("/observe");
          return Schema.decodeUnknownSync(VerificationSchema)(
            await observation.json()
          );
        };
        expect(await observe()).toMatchObject({ status: "waiting" });
        observations = pages.fix;
        const verified = await observe();
        expect(verified.checkedAt).toBeTypeOf("number");
        expect(verified).toMatchObject({
          status: "verified",
          label: "GET /books",
          failures: 0,
        });
        observations = undefined;
        expect(await observe()).toMatchObject({
          status: "verified",
          checkedAt: verified.checkedAt,
        });
        observations = [...pages.fix, ...pages.silent];
        expect(await observe()).toMatchObject({
          status: "regressed",
          failures: 1,
        });
        const ack = await fetch("/acknowledge");
        expect(await ack.json()).toBe(true);
        const snapshot = await fetch("/view");
        const acknowledged = readTicket(await snapshot.json());
        expect(acknowledged.meta.verification?.acknowledgedAt).toBeTypeOf(
          "number"
        );
        expect(acknowledged).toMatchObject({
          state: "merged",
          pendingCommands: [],
          spendMicros: ticket.spendMicros,
          meta: {
            verification: {
              status: "regressed",
            },
          },
        });
        const week = await fetch("/week");
        expect(await week.json()).toMatchObject({
          roles: [{ role: "triager", runs: 1, failed: 0 }],
        });
        const afterReplay = await fetch("/replay");
        expect(await afterReplay.json()).toBe(true);

        const before = [...notes, ...issueWrites];
        await reviewRun(instance, ticket.ticketKey, prompts, "fix");
        expect(drafts).toHaveLength(2);
        expect(drafts[1]).toMatchObject({
          draft: true,
          head: `factory/trace/${agentTrace.agent.trace}`,
        });
        const { body: proposal } = required(drafts[1]);
        expect(proposal).toContain(agentTrace.agent.trace);
        expect(proposal).not.toContain("Fixes BOOKS-4");
        expect([...notes, ...issueWrites]).toEqual(before);
      } else if (instrument) {
        expect(ticket.goal).toBe("instrument");
        await alert("resolved");
        const afterRecovery = await fetch("/view");
        expect(await afterRecovery.json()).toMatchObject({
          state: "pr_open",
          pendingCommands: [],
        });
        for (const prompt of prompts.slice(1)) {
          expect(prompt).toContain("Instrumentation only");
        }
        expect(drafts).toMatchObject([
          {
            draft: true,
          },
        ]);
        expect(required(drafts[0]).body).not.toContain("Fixes BOOKS-4");
        expect(required(drafts[0]).body).toContain("leaves the issue open");
        expect(notes).toHaveLength(0);
      } else {
        expect(notes).toEqual([
          expect.stringContaining("Check traffic at the origin."),
        ]);
        expect(drafts).toHaveLength(0);
        if (signal === "metrics") {
          expect(prompts[0]).toContain("Cite the alert threshold.");
          const request = z
            .object({ model: z.string(), tool_choice: z.unknown().optional() })
            .parse(JSON.parse(required(prompts[0])));
          expect(request.model).toBe("anthropic/claude-sonnet-5.5");
          expect(request).not.toMatchObject({
            tool_choice: { type: "function" },
          });
          const regression = {
            action: "unresolved",
            data: {
              issue: {
                ...issue,
                project: { id: "123", slug: project },
                substatus: "regressed",
              },
            },
          };
          await deliver("issue", "regression", regression);
          await deliver("issue", "regression", regression);
          const next = await settled(2);
          expect(next.state).toBe("reported");
          expect(prompts).toHaveLength(2);
          expect(prompts[1]).toContain(
            new Date(newDetection * 1000).toISOString()
          );
          const replayed = await fetch("/replay");
          expect(await replayed.json()).toBe(true);
        } else {
          const before = [...notes, ...issueWrites];
          await reviewRun(instance, ticket.ticketKey, prompts, "report");
          expect([...notes, ...issueWrites]).toEqual(before);
          expect(drafts).toHaveLength(0);
        }
      }
    } finally {
      await instance.dispose();
    }
  }
);
