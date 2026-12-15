import { inMemoryState } from "alchemy";
import * as Alchemist from "alchemy/Alchemist";
import { Effect } from "effect";
import { afterEach, expect, test, vi } from "vitest";

import recorded from "./fixtures/monitor.json" with { type: "json" };
import { setupStack } from "./sentry-setup.ts";
import type { Setup } from "./sentry-setup.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test("production monitors detect drift, retain adopted monitors and delete only their own", async () => {
  vi.stubEnv("SENTRY_AUTH_TOKEN", "test");
  const state = inMemoryState();
  const apply = (settings: Setup, stage = "prod") =>
    Effect.runPromise(
      Alchemist.plan({
        stack: setupStack("demo", settings, state),
        stage,
        adopt: true,
        operation: "deploy",
      }).pipe(
        Effect.tap(Alchemist.apply),
        Effect.map((plan) => plan.summary),
        Effect.provide(Alchemist.layer()),
        Effect.scoped
      )
    );

  const writes: string[] = [];
  // Project detector list from Sentry, with IDs, name and query redacted
  // and unrelated fields omitted. The read shape differs from the POST body.
  let monitors: (typeof recorded)[] = [];
  const root = "/api/0/organizations/demo";
  const respond = (url: string, init: { method: string; body: string }) => {
    const { pathname, searchParams } = new URL(url);
    if (
      init.method === "GET" &&
      searchParams.get("project") === "42" &&
      pathname === `${root}/detectors/`
    ) {
      return Response.json(monitors);
    }
    const action = `${init.method} ${pathname}`;
    writes.push(action);
    if (action === `POST ${root}/projects/42/detectors/`) {
      expect(JSON.parse(init.body)).toMatchObject({
        dataSources: [
          {
            queryType: 1,
            dataset: "events_analytics_platform",
            eventTypes: ["trace_item_log"],
            aggregate: "count(message)",
            query: "message:connected",
          },
        ],
        conditionGroup: {
          conditions: [
            { type: "lt", comparison: 10, conditionResult: 75 },
            { type: "gte", comparison: 10, conditionResult: 0 },
          ],
        },
      });
      monitors = [recorded];
      return Response.json(recorded, { status: 201 });
    }
    if (action === `PUT ${root}/detectors/78/`) {
      const body: unknown = JSON.parse(init.body);
      expect(body).toMatchObject({
        conditionGroup: {
          conditions: [
            { id: "12", comparison: 20 },
            { id: "13", comparison: 20 },
          ],
        },
      });
      expect(body).not.toHaveProperty("workflowIds");
      const changed = structuredClone(recorded);
      for (const condition of changed.conditionGroup.conditions) {
        condition.comparison = 20;
      }
      monitors = [changed];
      return Response.json(changed);
    }
    if (action === `DELETE ${root}/detectors/78/`) {
      monitors = [];
      return new Response(null, { status: 204 });
    }
    throw new Error(action);
  };
  vi.stubGlobal(
    "fetch",
    (url: string, init: { method: string; body: string }) =>
      Promise.resolve(respond(url, init))
  );

  const settings = {
    Connections: {
      projectId: "42",
      settings: {
        name: "Few connections",
        enabled: true,
        event: "trace_item_log",
        query: "message:connected",
        aggregate: "count(message)",
        timeWindow: 3600,
        environment: null,
        trigger: "lt",
        threshold: 10,
        extrapolationMode: "unknown",
      },
    },
  } satisfies Setup;
  await expect(apply(settings, "pr-42")).rejects.toThrow(
    "requires --stage prod"
  );
  monitors = [recorded];
  await expect(apply(settings)).rejects.toThrow("already exists");
  const adopted = {
    Connections: { ...settings.Connections, adopt: true, remoteId: "78" },
  } satisfies Setup;
  monitors = [{ ...recorded, enabled: false }];
  await expect(apply(adopted)).rejects.toThrow("Sentry differs");
  monitors = [recorded];
  await apply(adopted);
  await expect(apply({})).resolves.toMatchObject({ orphaned: 1 });
  expect(writes).toEqual([]);

  monitors = [];
  await apply(settings);
  await apply(settings);
  expect(writes).toEqual([`POST ${root}/projects/42/detectors/`]);
  settings.Connections.settings.threshold = 20;
  monitors = [{ ...recorded, enabled: false }];
  await expect(apply(settings)).rejects.toThrow("Sentry differs");
  expect(writes).toHaveLength(1);
  monitors = [recorded];
  await apply(settings);
  expect(await apply({})).toMatchObject({ delete: 1 });
  expect(writes).toEqual([
    `POST ${root}/projects/42/detectors/`,
    `PUT ${root}/detectors/78/`,
    `DELETE ${root}/detectors/78/`,
  ]);
});
