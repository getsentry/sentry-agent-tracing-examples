import { Effect, Redacted } from "effect";
import { afterEach, expect, test, vi } from "vitest";

import starter, { hosting } from "../factory.starter.ts";
import { checkStageAccess, deployment } from "./deployment.ts";

const plan = (
  workersSubdomain: string,
  productionDomain = "",
  telemetryProject = hosting.telemetryProject
) => {
  const target = deployment(
    starter,
    { ...hosting, workersSubdomain, productionDomain, telemetryProject },
    "prod"
  );
  return Effect.runPromise(
    checkStageAccess(target, Redacted.make("")).pipe(Effect.as(target.origin))
  );
};

const respond = (url: string) => {
  const { pathname, searchParams } = new URL(url);
  if (pathname === "/client/v4/accounts/123/workers/subdomain") {
    return Response.json({ result: { subdomain: "acme" } });
  }
  if (pathname === "/client/v4/zones") {
    return Response.json({
      result:
        searchParams.get("name") === "example.org"
          ? [{ name: "example.org", account: { id: "123" } }]
          : [],
    });
  }
  if (pathname === "/api/0/projects/acme/catalog-api/") {
    return Response.json({ id: "456" });
  }
  if (pathname === "/api/0/projects/acme/factory-agents/") {
    return Response.json({ id: "789" });
  }
  return new Response(null, { status: 404 });
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test("a new installation catches another account's webhook host and a mismatched telemetry project before provisioning", async () => {
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "123");
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "test");
  vi.stubEnv("SENTRY_AUTH_TOKEN", "test");
  vi.stubEnv("SENTRY_DSN", "https://public@example.org/789");
  vi.stubGlobal("fetch", (url: string) => Promise.resolve(respond(url)));
  await expect(plan("somebody-else")).rejects.toThrow("workersSubdomain");
  await expect(plan("acme", "factory.example.net")).rejects.toThrow(
    "productionDomain"
  );
  await expect(plan("acme", "", "catalog-api")).rejects.toThrow("SENTRY_DSN");
  expect(await plan("acme")).toBe(
    "https://coding-factory-prod.acme.workers.dev"
  );
  expect(await plan("acme", "factory.example.org")).toBe(
    "https://factory.example.org"
  );
});
