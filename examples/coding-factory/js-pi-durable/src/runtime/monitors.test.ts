import { createHmac, generateKeyPairSync } from "node:crypto";
import { build } from "esbuild";
import { convertV4MiniflareOptions, Miniflare, Response } from "miniflare";
import { beforeAll, expect, test, vi } from "vitest";
// Redacted Sentry occurrence, incident lookup and Explore response. Vary the signal
// and reading below. The signed alert envelope follows Sentry's workflow serializer.
import monitor from "../adapters/fixtures/monitor.json" with { type: "json" };
import type { RunInput } from "../agents/run.ts";
import type { TicketView } from "./ticket-object.ts";

const repo = "getsentry/coding-factory-fixture";
const project = "coding-factory-fixture-prod";
const issue = { id: "987", shortId: "BOOKS-4", title: "Catalog activity", project: { slug: project }, status: "unresolved" };
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
let script: string;
beforeAll(async () => {
  const buildResult = await build({
    entryPoints: ["src/runtime/fixtures/monitor-worker.ts"], bundle: true, write: false, format: "esm",
    conditions: ["workerd", "worker", "browser"], external: ["cloudflare:*", "node:*"],
  });
  script = buildResult.outputFiles[0]!.text;
});

// A scripted model reply, still decoded and submitted by the real triager tool.
function triage(args: object) {
  const call = { index: 0, id: "call1", type: "function", function: { name: "submit_triage", arguments: JSON.stringify(args) } };
  const chunk = { id: "response", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [call] }, finish_reason: "tool_calls" }],
    usage: { prompt_tokens: 100, completion_tokens: 80, total_tokens: 180 } };
  return new Response("data: " + JSON.stringify(chunk) + "\n\ndata: [DONE]\n\n", {
    headers: { "content-type": "text/event-stream" },
  });
}

test.each([
  { eventType: "trace_item_span", signal: "spans", verdict: "instrument", value: 121 },
  { eventType: "trace_item_log", signal: "logs", verdict: "report", value: 0 },
  { eventType: "trace_item_metric", signal: "metrics", verdict: "report", value: null },
])("$signal monitor without a stack reaches $verdict and replays without side effects", async ({ eventType, signal, verdict, value }) => {
  const instrument = verdict === "instrument";
  const upgrade = signal === "logs";
  const notes: string[] = [];
  const drafts: { title: string; body: string; draft: boolean }[] = [];
  const prompts: string[] = [];
  const identifiers: string[] = [];
  const trends: URLSearchParams[] = [];
  const reading = structuredClone(monitor.occurrence);
  const query = reading.evidenceData.dataSources[0]!.queryObj.snubaQuery;
  query.eventTypes = [eventType];
  const privateFilter = query.query;
  const latest = { occurrence: {
    ...reading,
    evidenceData: { ...reading.evidenceData, value: upgrade ? { value } : value },
  }, entries: [] };
  const instance = new Miniflare(convertV4MiniflareOptions({
    script, modules: true, cf: false, compatibilityDate: "2026-11-15", compatibilityFlags: ["nodejs_compat"],
    durableObjects: {
      TICKET: { className: "InspectableTicket", useSQLite: true }, CAPACITY: "CapacityObject", INBOX: "IssueInboxObject",
      TRIAGER: { className: "TriagerAgent", useSQLite: true }, FIXER: "Checkout", REVIEWER: "Checkout", SANDBOX: "Checkout",
    },
    bindings: {
      FACTORY_STAGE: "prod", FACTORY_TEAM_SLUG: "factory", FACTORY_PROJECTS: JSON.stringify({ "123": project }),
      SENTRY_INTERNAL_TOKEN: "offline", SENTRY_WEBHOOK_SECRET: "offline", OPENROUTER_API_KEY: "offline",
      GITHUB_APP_ID: "1", GITHUB_WEBHOOK_SECRET: "offline",
      GITHUB_APP_PRIVATE_KEY: privateKey.export({ format: "pem", type: "pkcs1" }).toString(),
    },
    async outboundService(request) {
      const { hostname, pathname, searchParams } = new URL(request.url);
      if (pathname.endsWith("/incident-groupopenperiod/")) {
        identifiers.push(searchParams.get("incident_identifier")!);
        return Response.json(monitor.period);
      }
      if (pathname.endsWith("/issues/987/")) return Response.json(issue);
      if (pathname.includes("/shortids/")) return Response.json({ group: issue });
      if (pathname.endsWith("/events/latest/")) return Response.json(latest);
      if (pathname.endsWith("/events-timeseries/")) {
        trends.push(searchParams);
        return value === null ? new Response(null, { status: 403 })
          : Response.json(monitor.trend);
      }
      if (pathname.endsWith("/factory/")) return Response.json({ id: "2", slug: "factory" });
      if (request.method === "PUT") return Response.json(issue);
      if (pathname.endsWith("/comments/")) {
        if (request.method === "POST") notes.push((await request.json() as { text: string }).text);
        return Response.json([]);
      }
      if (pathname.endsWith("/chat/completions")) {
        prompts.push(await request.text());
        return triage(instrument
          ? { verdict, summary: "Add a span around catalog lookup", targetRepo: repo, missingSignal: "trace" }
          : { verdict, summary: "No single code cause", findings: "Check traffic at the origin." });
      }
      if (hostname === "checkout.test") {
        const input = await request.json() as RunInput;
        prompts.push(input.prompt);
        const result = input.commandId.includes(":fixer:")
          ? { outcome: "change_submitted", commitSha: "sha1" }
          : { decision: "passed", prTitle: "Add a catalog span", prSummary: "Fixes BOOKS-4" };
        return Response.json({ status: "done", costMicros: 5000, result });
      }
      if (pathname.endsWith("/installation")) return Response.json({ id: 2 });
      if (pathname.endsWith("/access_tokens")) return Response.json({ token: "test", expires_at: "2030-01-01" });
      if (pathname.endsWith("/pulls")) {
        if (request.method === "GET") return Response.json([]);
        const draft = await request.json() as { head: string; title: string; body: string; draft: boolean };
        drafts.push(draft);
        return Response.json({ number: 7, state: "open", html_url: "https://forge.test/draft", head: { ref: draft.head, repo: { full_name: repo } } });
      }
      if (pathname.endsWith(repo)) return Response.json({ default_branch: "main" });
      return new Response("Unexpected request " + pathname, { status: 400 });
    },
  }));
  const fetch = (path: string) => instance.dispatchFetch("https://factory.test" + path);
  async function alert(action: "critical" | "resolved") {
    const body = JSON.stringify({ action, data: { metric_alert: {
      id: monitor.period.incidentId, identifier: monitor.period.incidentIdentifier, projects: [project], alert_rule: { name: "Catalog activity" },
    } } });
    const headers = {
      "sentry-hook-signature": createHmac("sha256", "offline").update(body).digest("hex"),
      "sentry-hook-resource": "metric_alert", "request-id": action,
    };
    const response = await instance.dispatchFetch("https://factory.test/api/webhooks/sentry", { method: "POST", body, headers });
    expect(response.status).toBe(204);
  }
  try {
    if (upgrade) {
      await fetch("/upgrade");
    } else {
      await alert("critical");
      await alert("critical"); // Repeat delivery.
    }
    const ticket = await vi.waitUntil(async () => {
      const view = await (await fetch("/view")).json() as TicketView;
      if (view.state === "stuck") throw new Error(view.stuckReason);
      return view.attempt && view.pendingCommands.length === 0 && view.state !== "waiting" ? view : undefined;
    }, { interval: 100, timeout: 35_000 });
    expect(ticket.state).toBe(instrument ? "pr_open" : "reported");
    expect(ticket.meta.monitor).toMatchObject({
      value, signal, windowSeconds: 3600, detectedAt: "2026-12-15T03:36:44.518Z",
      conditions: [{ type: "gt", comparison: 100 }],
    });
    expect(JSON.stringify(ticket)).not.toContain(privateFilter);
    expect(identifiers).toEqual(upgrade ? [] : ["222"]);
    expect(trends.map((params) => Object.fromEntries(params))).toMatchObject([{
      project, environment: "production", query: privateFilter, dataset: signal === "metrics" ? "tracemetrics" : signal,
      start: "2026-12-14T21:00:00.000Z", end: "2026-12-15T03:00:00.000Z", interval: "3600", yAxis: "count()",
    }]);
    expect(prompts[0]).toContain(privateFilter);
    if (value === null) expect(ticket.meta.missing).toContain("trend");
    else {
      expect(prompts[0]).toContain("1797282000000"); // First of six full intervals.
      expect(prompts[0]).not.toContain("1797303600000"); // Sentry also returns a point past the end.
    }
    if (upgrade) {
      expect(ticket.budgetMicros).toBe(4200000);
      expect(await (await fetch("/oldest")).json()).toMatchObject({ entries: [{ at: 83 }, { at: 82 }, { at: 81 }] });
    }
    expect(await (await fetch("/replay")).json()).toBe(true);
    expect(prompts).toHaveLength(instrument ? 3 : 1);
    if (instrument) {
      expect(ticket.goal).toBe("instrument");
      await alert("resolved");
      expect(await (await fetch("/view")).json()).toMatchObject({ state: "pr_open", pendingCommands: [] });
      for (const prompt of prompts.slice(1)) expect(prompt).toContain("Instrumentation only");
      expect(drafts).toMatchObject([{ draft: true, body: expect.stringContaining("leaves the issue open") }]);
      expect(drafts[0]!.body).not.toContain("Fixes BOOKS-4");
      expect(notes).toHaveLength(0);
    } else {
      expect(notes).toEqual([expect.stringContaining("Check traffic at the origin.")]);
      expect(drafts).toHaveLength(0);
    }
  } finally {
    await instance.dispose();
  }
});
