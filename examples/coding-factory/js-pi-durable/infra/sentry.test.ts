import { Effect } from "effect";
import { afterEach, expect, test, vi } from "vitest";
import { checkPreviewCleanup, deleteIntegration } from "./sentry.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test("a deployer who can create but cannot delete previews is stopped before deployment", async () => {
  vi.stubEnv("SENTRY_AUTH_TOKEN", "test");
  const access = ["org:write", "team:read", "project:write", "alerts:write"];
  const request = vi.fn(async () => Response.json({ access }));
  vi.stubGlobal("fetch", request);

  await expect(Effect.runPromise(checkPreviewCleanup("demo"))).rejects.toThrow("org:admin and team:admin");
  access.push("org:admin", "team:admin");
  await Effect.runPromise(checkPreviewCleanup("demo"));
  expect(request).toHaveBeenCalledWith("https://sentry.io/api/0/organizations/demo/", expect.objectContaining({ method: "GET" }));
});

test("losing permission during teardown stops deliveries and keeps deletion pending until it succeeds", async () => {
  vi.stubEnv("SENTRY_AUTH_TOKEN", "test");
  const request = vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockResolvedValueOnce(Response.json({}))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", request);

  await expect(Effect.runPromise(deleteIntegration("preview"))).rejects.toThrow("Retry destroy");
  await Effect.runPromise(deleteIntegration("preview"));
  const url = "https://sentry.io/api/0/sentry-apps/preview/";
  expect(request.mock.calls.map(([target, init]) => [target, init.method])).toEqual([
    [url, "DELETE"], [url, "PUT"], [url, "DELETE"],
  ]);
  expect(JSON.parse(request.mock.calls[1]![1].body)).toMatchObject({ events: [], isAlertable: false, webhookUrl: "" });
});
