// Real deliveries from Sentry, recorded on 2026-12-09 and 2026-12-10 with personal details removed.
// The first recorder kept only two headers, so the resolved and regressed fixtures have a made-up request-id.
import { createHmac } from "node:crypto";

import { describe, expect, it } from "vitest";

import eventAlert from "./fixtures/event-alert.json" with { type: "json" };
import assignedOtherProject from "./fixtures/issue-assigned-other-project.json" with { type: "json" };
import created from "./fixtures/issue-created.json" with { type: "json" };
import regressed from "./fixtures/issue-regressed.json" with { type: "json" };
import resolved from "./fixtures/issue-resolved.json" with { type: "json" };
import { decodeSentryWebhook } from "./sentry-webhooks.ts";
import type { WatchedProjects } from "./sentry-webhooks.ts";
import { validWebhookSignature } from "./webhook-request.ts";

const watched: WatchedProjects = {
  slugs: new Set(["coding-factory-fixture-prod"]),
  alerts: new Set(["coding-factory-fixture-prod"]),
  slugById: { "4512575495143424": "coding-factory-fixture-prod" },
};

const decode = (
  recorded: { headers: Record<string, string>; body: unknown },
  projects = watched
) =>
  decodeSentryWebhook(
    recorded.headers["sentry-hook-resource"] ?? "",
    recorded.headers["request-id"] ?? "",
    recorded.body,
    projects
  );

const comment = (text: string) =>
  decodeSentryWebhook(
    "comment",
    "delivery",
    {
      action: "created",
      actor: { type: "user" },
      data: {
        issue_id: "1234",
        project_slug: "coding-factory-fixture-prod",
        comment: text,
      },
    },
    watched
  );

describe("decodeSentryWebhook on recorded deliveries", () => {
  it("routes the hand-off alert to the issue inbox by numeric project id", () => {
    expect(decode(eventAlert, { ...watched, alerts: new Set() })).toEqual({
      route: "drop",
      reason: "assignment_only",
    });
    expect(decode(eventAlert)).toMatchObject({
      route: "inbox",
      webhook: {
        kind: "event_alert",
        issueId: "7892075410",
        eventNotBefore: eventAlert.body.data.event.datetime,
        projectSlug: "coding-factory-fixture-prod",
      },
    });
  });

  it("turns issue created, resolved and regressed into ticket webhooks", () => {
    expect(decode(created)).toMatchObject({
      route: "ticket",
      webhook: {
        kind: "issue_created",
        ticketKey: "CODING-FACTORY-FIXTURE-PROD-3",
      },
    });
    expect(decode(resolved)).toMatchObject({
      route: "ticket",
      webhook: {
        kind: "issue_resolved",
        ticketKey: "CODING-FACTORY-FIXTURE-PROD-1",
      },
    });
    expect(decode(regressed)).toMatchObject({
      route: "ticket",
      webhook: {
        kind: "issue_reopened",
        ticketKey: "CODING-FACTORY-FIXTURE-PROD-1",
        regressed: true,
        eventNotBefore: regressed.body.data.issue.lastSeen,
      },
    });
  });

  it("keeps a factory note from authorizing more spend even under a user actor", () => {
    expect(comment("Budget spent\n\n[BOOKS-24:a1:note_stuck:8]")).toMatchObject(
      { webhook: { isBotAuthor: true } }
    );
    expect(comment("Try the empty list case")).toMatchObject({
      webhook: { isBotAuthor: false },
    });
  });

  it("drops issues from projects the factory doesn't watch", () => {
    expect(decode(assignedOtherProject)).toEqual({
      route: "drop",
      reason: "unconfigured_project",
    });
  });
});

describe("validWebhookSignature", () => {
  it("accepts the HMAC of the exact bytes and rejects any other bytes", async () => {
    const secret = "test-client-secret";
    const body = new TextEncoder().encode(JSON.stringify(created.body));
    const signature = createHmac("sha256", secret).update(body).digest("hex");

    expect(await validWebhookSignature(body, signature, secret)).toBe(true);
    expect(
      await validWebhookSignature(
        new Uint8Array([0xef, 0xbb, 0xbf, ...body]),
        signature,
        secret
      )
    ).toBe(false);
    expect(await validWebhookSignature(body, signature, "other-secret")).toBe(
      false
    );
  });
});
