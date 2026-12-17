// Drive the Worker, including its real storage, alarms, and signed webhook boundary.
// Sentry, GitHub and the model provider are offline. Test credentials never reach the network.
import { createHash, createHmac, generateKeyPairSync } from "node:crypto";

import * as Schema from "effect/Schema";
import { build } from "esbuild";
import { convertV4MiniflareOptions, Miniflare, Response } from "miniflare";
import { expect, test, vi } from "vitest";

import { workerDefines } from "../../infra/definition.ts";
import bookException from "../adapters/fixtures/book-exception.json" with { type: "json" };
import alert from "../adapters/fixtures/event-alert.json" with { type: "json" };
import { FactoryScreenSchema } from "../core/factory-screen.ts";
import type { TicketRow } from "../core/factory-screen.ts";
import { hasText } from "../core/text.ts";
import { required } from "../testing/required.ts";

const origin = "https://coding-factory-pr-5.acme.workers.dev";
const project = "catalog-api";
const ticket = "CATALOG-API-A";

test(
  "only the signed-in operator can finish setup and act on the current stop of a live ticket",
  { timeout: 30_000 },
  async () => {
    const { outputFiles } = await build({
      define: workerDefines(),
      entryPoints: ["src/worker.ts"],
      alias: { "#factory": "./factory.starter.ts" },
      bundle: true,
      write: false,
      format: "esm",
      conditions: ["workerd", "worker", "browser"],
      external: ["cloudflare:*", "node:*"],
    });
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    let issueAccess = false;
    let agentRequest = "";
    let challenge: string | null;
    let selectedOrg = "another-org";
    const mf = new Miniflare(
      convertV4MiniflareOptions({
        modules: true,
        script: required(outputFiles[0]).text,
        compatibilityDate: "2026-11-15",
        compatibilityFlags: ["nodejs_compat"],
        cf: false,
        bindings: {
          OPENROUTER_API_KEY: "local-only",
          FACTORY_ORIGIN: origin,
          FACTORY_OPERATOR_ID: "42",
          FACTORY_STAGE: "pr-5",
          FACTORY_ENCRYPTION_KEY: "k".repeat(32),
          FACTORY_PROJECTS: JSON.stringify({ "123": project }),
          FACTORY_TEAM_SLUG: "factory-pr-5",
          SENTRY_INTEGRATION_SLUG: "internal",
          SENTRY_OAUTH_CLIENT_ID: "client",
          SENTRY_OAUTH_CLIENT_SECRET: "secret",
          GITHUB_WEBHOOK_SECRET: "github",
          SENTRY_WEBHOOK_SECRET: "sentry",
        },
        durableObjects: {
          SETUP: "SetupObject",
          TICKET: "TicketObject",
          CAPACITY: "CapacityObject",
          INBOX: "IssueInboxObject",
          TRIAGER: { className: "TriagerAgent", useSQLite: true },
          FIXER: "FixerAgent",
          REVIEWER: "ReviewerAgent",
          SANDBOX: "SandboxObject",
        },
        async outboundService(request) {
          const { pathname } = new URL(request.url);
          if (pathname === "/oauth/token/") {
            const form = new URLSearchParams(await request.text());
            const hash = createHash("sha256")
              .update(form.get("code_verifier") ?? "")
              .digest("base64url");
            if (hash !== challenge) {
              return new Response(null, { status: 400 });
            }
            return Response.json({
              access_token: "session",
              user: { id: form.get("code") },
            });
          }
          if (pathname === "/api/0/organizations/acme/") {
            return Response.json({ slug: selectedOrg });
          }
          if (pathname === "/app-manifests/app/conversions") {
            return Response.json({
              id: 1,
              slug: "app",
              pem: privateKey.export({ type: "pkcs1", format: "pem" }),
            });
          }
          if (pathname.endsWith("/installation")) {
            return Response.json({ id: 2 });
          }
          if (pathname.endsWith("/access_tokens")) {
            return Response.json({
              token: "installed",
              expires_at: "2030-01-01",
            });
          }
          if (pathname === "/repos/acme/catalog") {
            return Response.json({ default_branch: "main" });
          }
          if (pathname.endsWith("/chat/completions")) {
            agentRequest = await request.text();
            return Response.json(
              { error: { message: "Access revoked" } },
              { status: 403 }
            );
          }
          if (pathname === "/api/0/") {
            const integration =
              request.headers.get("authorization") === "Bearer read-only";
            return Response.json({
              auth: { scopes: ["org:read", "project:read", "event:read"] },
              user: {
                email: integration
                  ? "internal@proxy-user.sentry.io"
                  : "human@example.com",
              },
            });
          }
          const token = request.headers.get("authorization");
          if (token === "Bearer read-only" || token === "Bearer personal") {
            if (pathname.endsWith(`/${project}/`)) {
              return Response.json({ slug: project });
            }
            if (issueAccess && pathname.includes("/shortids/")) {
              return Response.json({
                group: {
                  id: "1234",
                  shortId: ticket,
                  title: "Missing book",
                  status: "unresolved",
                  project: { slug: project },
                },
              });
            }
            if (issueAccess && pathname.endsWith("/events/latest/")) {
              return Response.json({
                ...bookException,
                contexts: alert.body.data.event.contexts,
                title: "Missing book",
                platform: "node",
              });
            }
            if (pathname.endsWith("/stacktrace-link/")) {
              return Response.json({
                config: null,
                sourceUrl: null,
                integrations: [],
                error: "no_code_mappings_for_project",
              });
            }
            // A revoked permission on the issue stops the ticket at evidence gathering.
            return new Response("No issue access", { status: 403 });
          }
          return new Response(null, { status: 401 });
        },
      })
    );

    const get = (path = "", cookie = "") =>
      mf.dispatchFetch(`${origin}/api/factory${path}`, {
        headers: { cookie },
        redirect: "manual",
      });
    const login = async (code: string) => {
      const start = await get("/sign-in");
      const auth = new URL(required(start.headers.get("location")));
      challenge = auth.searchParams.get("code_challenge");
      const state = auth.searchParams.get("state");
      const cookie = required(
        required(start.headers.get("set-cookie")).split(";")[0]
      );
      const back = await get(`/callback?code=${code}&state=${state}`, cookie);
      return back.headers
        .getSetCookie()
        .find((header) => header.startsWith("__Host-factory-session="))
        ?.split(";")[0];
    };
    try {
      const signedOut = await get();
      const signedOutScreen = FactoryScreenSchema.cases.SignedOut.make({
        configured: true,
      });
      expect(await signedOut.json()).toEqual(signedOutScreen);
      expect(await login("42")).toBeUndefined();
      selectedOrg = "acme";
      expect(await login("other")).toBeUndefined();
      const cookie = required(await login("42"));
      expect(cookie).toBeTruthy();
      const read = async () => {
        const screen = await get("", cookie);
        return Schema.decodeUnknownSync(FactoryScreenSchema)(
          await screen.json()
        );
      };
      const post = (
        path: string,
        fields: Record<string, string>,
        from = origin
      ) =>
        mf.dispatchFetch(`${origin}/api/factory/${path}`, {
          method: "POST",
          redirect: "manual",
          body: new URLSearchParams(fields).toString(),
          headers: {
            cookie,
            origin: from,
            "content-type": "application/x-www-form-urlencoded",
          },
        });
      const first = await read();
      if (!FactoryScreenSchema.guards.Setup(first) || !hasText(first.state)) {
        throw new Error("Missing setup");
      }
      await get(`/github?code=app&state=${first.state}`, cookie);
      expect(await read()).toMatchObject({ step: "install" });
      await post("installed", {});
      expect(await read()).toMatchObject({ step: "sentry" });
      const personal = await post("connect", { token: "personal" });
      expect(personal.headers.get("location")).toBe("/?notice=token");
      await post("connect", { token: "read-only" });
      const floor = await read();
      expect(floor).toMatchObject({
        org: "acme",
        projects: ["catalog-api"],
        repos: ["acme/catalog"],
        tickets: [],
        capacity: { reviewSlots: 1, dailySpendMicros: 10_000_000 },
      });

      const body = JSON.stringify({
        action: "assigned",
        data: {
          issue: {
            id: "1234",
            shortId: ticket,
            title: "Missing book",
            status: "unresolved",
            project: { id: "123", slug: project },
            assignedTo: { type: "team", name: "factory-pr-5" },
          },
        },
      });
      const delivery = await mf.dispatchFetch(`${origin}/api/webhooks/sentry`, {
        method: "POST",
        body,
        headers: {
          "sentry-hook-signature": createHmac("sha256", "sentry")
            .update(body)
            .digest("hex"),
          "sentry-hook-resource": "issue",
          "request-id": "delivery",
        },
      });
      expect(delivery.status).toBe(204);
      const stopped = (previous?: string) =>
        vi.waitUntil(
          async () => {
            const data = await read();
            const row = FactoryScreenSchema.guards.Floor(data)
              ? data.tickets.at(0)
              : undefined;
            return row?.state === "stuck" && row.revision !== previous
              ? row
              : undefined;
          },
          { timeout: 12_000, interval: 100 }
        );
      const firstStop: TicketRow = await stopped();
      expect(firstStop.project).toBe(project);
      expect(firstStop.activity[0]).toMatchObject({
        state: "stuck",
        attempt: 1,
      });
      expect(firstStop.activity.at(-1)?.event).toBe("assigned");
      expect(firstStop.reason).toContain("403");
      expect(firstStop.budgetMicros).toBe(5_000_000);
      const resume = {
        action: "resume",
        ticket,
        revision: firstStop.revision,
        hint: "Check the new release",
      };
      const crossOrigin = await post(
        "control",
        resume,
        "https://other.example"
      );
      expect(crossOrigin.status).toBe(403);
      issueAccess = true;
      const accepted = await post("control", resume);
      expect(accepted.headers.get("location")).toBe(`/?ticket=${ticket}`);
      const next = await stopped(firstStop.revision);
      expect(agentRequest).toContain(resume.hint);
      expect(agentRequest).toContain("acme/catalog");
      expect(next.sourceWarning).toMatch(/no .*mapping/iu);
      expect(next.issueTraceId).toBe(
        alert.body.data.event.contexts.trace.trace_id
      );
      expect(next.attempt).toBe(firstStop.attempt);
      expect(next.activity).toContainEqual(
        expect.objectContaining({ event: "resume", attempt: firstStop.attempt })
      );
      expect(JSON.stringify(next.activity)).not.toContain(resume.hint);
      const stale = await post("control", resume);
      expect(stale.headers.get("location")).toBe(
        `/?ticket=${ticket}&notice=changed`
      );
      await post("control", {
        action: "ignore",
        ticket,
        revision: next.revision,
      });
      expect(await read()).toMatchObject({
        tickets: [{ key: ticket, state: "abandoned" }],
      });
      const loggedOut = await get();
      expect(await loggedOut.json()).toEqual(signedOutScreen);
    } finally {
      await mf.dispose();
    }
  }
);
