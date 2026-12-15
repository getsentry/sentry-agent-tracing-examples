import { createHmac } from "node:crypto";

import { build } from "esbuild";
import { convertV4MiniflareOptions, Miniflare, Response } from "miniflare";
import { expect, test, vi } from "vitest";

import type { TicketView } from "./ticket-object.ts";

test("Linear → blocked commit → Resume → draft → merge while a notification retries", async () => {
  const bundle = await build({
    entryPoints: ["src/runtime/fixtures/extension-worker.ts"],
    bundle: true,
    write: false,
    format: "esm",
    conditions: ["workerd", "worker", "browser"],
    external: ["cloudflare:*", "node:*"],
  });
  const pushes: string[] = [];
  const notifications: string[] = [];
  const drafts: string[] = [];
  const instance = new Miniflare(
    convertV4MiniflareOptions({
      script: bundle.outputFiles[0]!.text,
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
          throw new Error("Unexpected outbound request to " + url.hostname);
        }
        return new Response();
      },
    })
  );
  const base = "https://factory.test";
  const settled = (state: string) =>
    vi.waitUntil(
      async () => {
        const ticket = (await (
          await instance.dispatchFetch(base + "/view")
        ).json()) as TicketView;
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
      instance.dispatchFetch(base + "/api/webhooks/linear", {
        method: "POST",
        body,
        headers: {
          "Linear-Delivery": "assignment",
          "Linear-Signature": signature,
        },
      });
    expect((await send("0".repeat(64))).status).toBe(401);
    const signature = createHmac("sha256", "secret").update(body).digest("hex");
    const accepted = await send(signature);
    expect(accepted.status, await accepted.text()).toBe(200);
    expect((await send(signature)).status).toBe(200);
    const stopped = await settled("stuck");
    expect(stopped.stuckReason).toContain("private-key-scan");
    expect(stopped.spendMicros).toBe(10_000);
    expect(pushes).toEqual([]);
    expect(await (await instance.dispatchFetch(base + "/resume")).json()).toBe(
      true
    );
    const draft = await settled("pr_open");
    const operations = await (
      await instance.dispatchFetch(base + "/operations")
    ).json();
    expect(operations).toHaveLength(2);
    expect(draft.spendMicros).toBe(20_000);
    expect(pushes).toEqual(["c".repeat(40)]);
    expect(drafts).toEqual(["factory/linear/ENG-12"]);
    await vi.waitUntil(() => notifications.length === 1);
    expect(JSON.parse(notifications[0]!).prNumber).toBe(7);
    await instance.dispatchFetch(base + "/api/webhooks/test-forge", {
      method: "POST",
      body: drafts[0],
    });
    expect((await settled("merged")).ticketKey).toBe("linear:ENG-12");
    await vi.waitUntil(() => notifications.length === 2, { timeout: 15_000 });
    expect(notifications[1]).toBe(notifications[0]);
  } finally {
    await instance.dispose();
  }
});
