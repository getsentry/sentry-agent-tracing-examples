import { createHmac } from "node:crypto";

import { build } from "esbuild";
import * as fc from "fast-check";
import { convertV4MiniflareOptions, Miniflare, Response } from "miniflare";
import { expect, test, vi } from "vitest";

import { workerDefines } from "../../infra/definition.ts";
import { factoryReview } from "../../reference.ts";
import { asTicketKey } from "../core/factory-types.ts";
import { readTicket } from "../testing/read-ticket.ts";
import { required } from "../testing/required.ts";

const change = (path: string, added: string) =>
  `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n${added}`;
test("a Factory proposal must stay inside the example and add a test or replay", async () => {
  const step = required(factoryReview.afterFix[0]);
  const root = "examples/coding-factory/js-pi-durable";
  const runtime = change(`${root}/src/runtime/sandbox-object.ts`, "+fix\n");
  const testFile = `${root}/src/runtime/sandbox-object.test.ts`;
  const edits = fc.shuffledSubarray([
    { diff: change(testFile, "+test()\n"), proof: true, outside: false },
    {
      diff: change(`${root}/src/runtime/extensions.test.ts`, ""),
      proof: false,
      outside: false,
    },
    {
      diff: change(`${root}/emulate.yaml`, "+  times: 2\n"),
      proof: true,
      outside: false,
    },
    {
      diff: change("docs/system/ledger-table.md", "+row\n"),
      proof: false,
      outside: false,
    },
    {
      diff: change("docs/system/ledger.md", "+rule\n"),
      proof: false,
      outside: true,
    },
    {
      diff: change("tools/checker/src/runner.ts", "+change\n"),
      proof: false,
      outside: true,
    },
  ]);
  await fc.assert(
    fc.asyncProperty(edits, async (files) => {
      const result = await step.run({
        commandId: "check",
        ticketKey: asTicketKey("FACTORY-1"),
        stage: "prod",
        secret: () => {
          throw new Error("No secrets in a patch check");
        },
        commitSha: "a".repeat(40),
        patch: () =>
          Promise.resolve(runtime + files.map((file) => file.diff).join("")),
      });
      expect(result.pass).toBe(
        files.some((file) => file.proof) && !files.some((file) => file.outside)
      );
    })
  );
});

test("Linear → blocked commit → Resume → draft → merge while a notification retries", async () => {
  const bundle = await build({
    define: workerDefines(),
    entryPoints: ["src/runtime/fixtures/extension-worker.ts"],
    bundle: true,
    write: false,
    format: "esm",
    conditions: ["factory-scenario", "workerd", "worker", "browser"],
    external: ["cloudflare:*", "node:*"],
  });
  const pushes: string[] = [];
  const notifications: string[] = [];
  const drafts: string[] = [];
  const instance = new Miniflare(
    convertV4MiniflareOptions({
      script: required(bundle.outputFiles[0]).text,
      modules: true,
      cf: false,
      compatibilityDate: "2026-11-15",
      compatibilityFlags: ["nodejs_compat"],
      durableObjects: {
        TICKET: { className: "TicketObject", useSQLite: true },
        CAPACITY: "CapacityObject",
      },
      bindings: {
        FACTORY_STAGE: "prod",
        FACTORY_TEAM_SLUG: "factory",
        FACTORY_PROJECTS: "{}",
        SENTRY_INTERNAL_TOKEN: "offline",
        SENTRY_WEBHOOK_SECRET: "offline",
        GITHUB_APP_ID: "1",
        GITHUB_WEBHOOK_SECRET: "offline",
        GITHUB_APP_PRIVATE_KEY: "offline",
        FACTORY_EXT_LINEAR_SIGNING_SECRET: "secret",
        FACTORY_EXT_LINEAR_API_KEY: "read",
      },
      async outboundService(request) {
        const url = new URL(request.url);
        if (
          url.hostname === "api.linear.app" &&
          request.headers.get("authorization") === "read"
        ) {
          return Response.json({
            data: {
              issue: {
                identifier: "ENG-12",
                title: "Missing page",
                url: "https://linear.app/example/issue/ENG-12",
                description: "Page two",
                team: { key: "ENG" },
                assignee: { id: "operator" },
                state: { type: "started" },
              },
            },
          });
        }
        if (url.pathname === "/push") {
          pushes.push(await request.text());
        } else if (url.pathname === "/draft") {
          drafts.push(await request.text());
        } else if (url.pathname === "/notify") {
          notifications.push(await request.text());
          if (notifications.length === 1) {
            return new Response(null, { status: 503 });
          }
        } else {
          throw new Error(`Unexpected outbound request to ${url.hostname}`);
        }
        return new Response();
      },
    })
  );
  const base = "https://factory.test";
  const settled = (state: string) =>
    vi.waitUntil(
      async () => {
        const response = await instance.dispatchFetch(`${base}/view`);
        const ticket = readTicket(await response.json());
        if (
          ticket.state === "stuck" &&
          state !== "stuck" &&
          !ticket.pendingCommands.length
        ) {
          throw new Error(ticket.stuckReason);
        }
        return ticket.state === state && !ticket.pendingCommands.length
          ? ticket
          : undefined;
      },
      { interval: 80, timeout: 10_000 }
    );
  try {
    const body = JSON.stringify({
      type: "Issue",
      action: "update",
      data: { id: "issue" },
      updatedFrom: { assigneeId: null },
      webhookTimestamp: Date.now(),
    });
    const send = (signature: string) =>
      instance.dispatchFetch(`${base}/api/webhooks/linear`, {
        method: "POST",
        body,
        headers: {
          "Linear-Delivery": "assignment",
          "Linear-Signature": signature,
        },
      });
    const invalid = await send("0".repeat(64));
    expect(invalid.status).toBe(401);
    const signature = createHmac("sha256", "secret").update(body).digest("hex");
    const accepted = await send(signature);
    expect(accepted.status, await accepted.text()).toBe(200);
    const valid = await send(signature);
    expect(valid.status).toBe(200);
    const stopped = await settled("stuck");
    expect(stopped.stuckReason).toContain("private-key-scan");
    expect(stopped.spendMicros).toBe(10_000);
    expect(pushes).toEqual([]);
    const resumed = await instance.dispatchFetch(`${base}/resume`);
    expect(await resumed.json()).toBe(true);
    const draft = await settled("pr_open");
    const log = await instance.dispatchFetch(`${base}/operations`);
    const operations = await log.json();
    expect(operations).toHaveLength(2);
    expect(draft.spendMicros).toBe(20_000);
    expect(pushes).toEqual(["c".repeat(40)]);
    expect(drafts).toEqual(["factory/linear/ENG-12"]);
    await vi.waitUntil(() => notifications.length === 1);
    expect(JSON.parse(required(notifications[0]))).toMatchObject({
      prNumber: 7,
    });
    await instance.dispatchFetch(`${base}/api/webhooks/test-forge`, {
      method: "POST",
      body: drafts[0],
    });
    const merged = await settled("merged");
    expect(merged.ticketKey).toBe("linear:ENG-12");
    expect(merged.meta.verification).toBeUndefined();
    await vi.waitUntil(() => notifications.length === 2, { timeout: 15_000 });
    expect(notifications[1]).toBe(notifications[0]);
  } finally {
    await instance.dispose();
  }
});
