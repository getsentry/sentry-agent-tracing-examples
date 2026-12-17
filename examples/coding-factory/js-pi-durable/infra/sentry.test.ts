import { Effect } from "effect";
import { afterEach, expect, test, vi } from "vitest";

import { required } from "../src/testing/required.ts";
import {
  checkPreviewCleanup,
  deleteIntegration,
  resolveMonitors,
} from "./sentry.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test("a deployer who can create but cannot delete previews is stopped before deployment", async () => {
  vi.stubEnv("SENTRY_AUTH_TOKEN", "test");
  const access = ["org:write", "team:read", "project:write", "alerts:write"];
  const request = vi.fn(() => Promise.resolve(Response.json({ access })));
  vi.stubGlobal("fetch", request);

  await expect(Effect.runPromise(checkPreviewCleanup("demo"))).rejects.toThrow(
    "org:admin and team:admin"
  );
  access.push("org:admin", "team:admin");
  await Effect.runPromise(checkPreviewCleanup("demo"));
  expect(request).toHaveBeenCalledWith(
    "https://sentry.io/api/0/organizations/demo/",
    expect.objectContaining({ method: "GET" })
  );
});

test("losing permission during teardown stops deliveries and keeps deletion pending until it succeeds", async () => {
  vi.stubEnv("SENTRY_AUTH_TOKEN", "test");
  const request = vi
    .fn<
      (url: string, init: { method: string; body: string }) => Promise<Response>
    >()
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockResolvedValueOnce(Response.json({}))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", request);

  await expect(Effect.runPromise(deleteIntegration("preview"))).rejects.toThrow(
    "Retry destroy"
  );
  await Effect.runPromise(deleteIntegration("preview"));
  const url = "https://sentry.io/api/0/sentry-apps/preview/";
  expect(
    request.mock.calls.map(([target, init]) => [target, init.method])
  ).toEqual([
    [url, "DELETE"],
    [url, "PUT"],
    [url, "DELETE"],
  ]);
  expect(JSON.parse(required(request.mock.calls[1])[1].body)).toMatchObject({
    events: [],
    isAlertable: false,
    webhookUrl: "",
  });
});

test("a hand-off plan targets the named monitors in one project and catches a deleted monitor", async () => {
  vi.stubEnv("SENTRY_AUTH_TOKEN", "test");
  const second = [{ id: "3", name: "Slow checkout" }];
  const page = (url: string) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith("/projects/demo/shop/")) {
      return Response.json({ id: "42" });
    }
    if (searchParams.get("project") !== "42") {
      return new Response(null, { status: 404 });
    }
    if (searchParams.get("cursor") === "next-page") {
      return Response.json(second);
    }
    return Response.json([{ id: "2", name: "Issue Stream" }], {
      headers: {
        link: '<https://sentry.io/>; rel="next"; results="true"; cursor="next-page"',
      },
    });
  };
  vi.stubGlobal("fetch", (url: string) => Promise.resolve(page(url)));
  expect(await Effect.runPromise(resolveMonitors("demo", "shop", []))).toEqual({
    projectId: "42",
    detectorIds: [],
  });
  const plan = resolveMonitors("demo", "shop", [
    "Issue Stream",
    "Slow checkout",
  ]);
  expect(await Effect.runPromise(plan)).toEqual({
    projectId: "42",
    detectorIds: ["2", "3"],
  });
  second.pop();
  await expect(Effect.runPromise(plan)).rejects.toThrow("Slow checkout");
});
