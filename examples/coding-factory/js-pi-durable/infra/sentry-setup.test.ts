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

test("a production plan adopts only an exact match, catches drift and releases the mapping on removal", async () => {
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

  const mapping = {
    id: "53",
    projectId: "42",
    repoId: "91",
    integrationId: "17",
    stackRoot: "",
    sourceRoot: "",
    defaultBranch: "main",
    automaticallyGenerated: true,
  };
  const writes: string[] = [];
  // Project detector list from Sentry, with IDs, name and query redacted
  // and unrelated fields omitted. The read shape differs from the POST body.
  let monitors: (typeof recorded)[] = [];
  const root = "/api/0/organizations/demo";
  const respond = (url: string, init: { method: string; body: string }) => {
    const { pathname, searchParams } = new URL(url);
    if (init.method === "GET" && searchParams.get("project") === "42") {
      if (pathname === `${root}/code-mappings/`) {
        return Response.json([mapping]);
      }
      if (pathname === `${root}/detectors/`) {
        return Response.json(monitors);
      }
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
    if (action === `PUT ${root}/code-mappings/53/`) {
      expect(JSON.parse(init.body)).toMatchObject({
        projectId: "42",
        repositoryId: "91",
        defaultBranch: "stable",
      });
      mapping.defaultBranch = "stable";
      return Response.json(mapping);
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

  const sources = {
    projectId: "42",
    settings: {
      kind: "mapping",
      repositoryId: "91",
      integrationId: "17",
      stackRoot: "",
      sourceRoot: "",
      defaultBranch: "main",
    },
  } as const;
  const settings = {
    Sources: { ...sources, adopt: true, remoteId: "53" },
    Connections: {
      projectId: "42",
      settings: {
        kind: "monitor",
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
  await expect(apply({ ...settings, Sources: sources })).rejects.toThrow(
    "already exists"
  );
  mapping.defaultBranch = "elsewhere";
  await expect(apply(settings)).rejects.toThrow("Sentry differs");
  expect(writes).toEqual([]);
  mapping.defaultBranch = "main";
  await apply(settings);
  await apply(settings);
  expect(writes).toEqual([`POST ${root}/projects/42/detectors/`]);

  settings.Connections.settings.threshold = 20;
  mapping.defaultBranch = "elsewhere";
  await expect(apply(settings)).rejects.toThrow("Sentry differs");
  expect(writes).toHaveLength(1);
  mapping.defaultBranch = "main";
  await apply(settings);
  await apply({
    ...settings,
    Sources: {
      ...settings.Sources,
      settings: { ...sources.settings, defaultBranch: "stable" },
    },
  });
  expect(await apply({})).toMatchObject({ orphaned: 1, delete: 1 });
  expect(writes).toEqual([
    `POST ${root}/projects/42/detectors/`,
    `PUT ${root}/detectors/78/`,
    `PUT ${root}/code-mappings/53/`,
    `DELETE ${root}/detectors/78/`,
  ]);
});
