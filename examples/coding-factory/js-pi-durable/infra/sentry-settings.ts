import { isDeepStrictEqual } from "node:util";

import { Effect } from "effect";
import { z } from "zod";

import { call, must, projectDetectors, SentryProviderError } from "./sentry.ts";

// sentry-manual: monitor-evidence
const id = z.string().regex(/^\d+$/u);
const monitor = z.strictObject({
  name: z.string().min(1),
  enabled: z.boolean(),
  event: z.enum(["trace_item_span", "trace_item_log", "trace_item_metric"]),
  query: z.string(),
  aggregate: z.string().min(1),
  environment: z.string().nullable(),
  timeWindow: z.number().int().positive(),
  trigger: z.enum(["gt", "lt"]),
  threshold: z.number(),
  extrapolationMode: z.enum(["unknown", "client_and_server_weighted"]),
});
const target = z.object({ projectId: id, settings: monitor });
const declaration = z.discriminatedUnion("adopt", [
  target.extend({ adopt: z.literal(true), remoteId: id }).strict(),
  target.extend({ adopt: z.literal(false).optional() }).strict(),
]);
export type Declaration = z.infer<typeof declaration>;
export const props = z.object({
  org: z.string().regex(/^[\w-]+$/u),
  resource: declaration,
});
export type Props = z.infer<typeof props>;

export const identity = ({ org, resource: { projectId, settings } }: Props) =>
  JSON.stringify([org, projectId, settings.name]);

const item = (p: Props, remoteId: string) =>
  `/organizations/${p.org}/detectors/${remoteId}/`;
const problem = (p: Props, message: string) =>
  new SentryProviderError({ message: `${identity(p)}: ${message}` });

const row = z.looseObject({ id, projectId: id });
const metric = z.object({
  type: z.literal("metric_issue"),
  name: z.string(),
  enabled: z.boolean(),
  config: z.strictObject({ detectionType: z.literal("static") }),
  dataSources: z.tuple([
    z.object({
      type: z.literal("snuba_query_subscription"),
      queryObj: z.object({
        snubaQuery: z.object({
          dataset: z.literal("events_analytics_platform"),
          query: z.string(),
          aggregate: z.string(),
          timeWindow: z.number(),
          environment: z.string().nullable(),
          eventTypes: z.tuple([z.string()]),
          extrapolationMode: z.string(),
        }),
      }),
    }),
  ]),
  conditionGroup: z.object({
    logicType: z.literal("any"),
    conditions: z.array(
      z.object({
        id,
        type: z.string(),
        comparison: z.number(),
        conditionResult: z.number(),
      })
    ),
  }),
});
// Sentry nests the read query in a subscription but expects the query itself on writes.
// Compare only settings we own. In particular, the Worker stack owns workflow links.
const desired = (p: Props, current?: z.infer<typeof metric>) => {
  const { name, enabled, event, trigger, threshold, ...query } =
    p.resource.settings;
  // A PUT without condition IDs would delete and recreate both conditions.
  const condition = (conditionResult: number, type: string) => {
    const existing = current?.conditionGroup.conditions.find(
      (c) => c.conditionResult === conditionResult
    );
    return {
      ...(existing ? { id: existing.id } : {}),
      type,
      comparison: threshold,
      conditionResult,
    };
  };
  return {
    type: "metric_issue",
    name,
    enabled,
    config: { detectionType: "static" },
    dataSources: [
      {
        dataset: "events_analytics_platform",
        ...query,
        eventTypes: [event],
      },
    ],
    conditionGroup: {
      logicType: "any",
      conditions: [
        condition(75, trigger),
        condition(0, trigger === "gt" ? "lte" : "gte"),
      ],
    },
  };
};

const matches = (p: Props, value: unknown) => {
  const { data } = metric.safeParse(value);
  if (!data) {
    return false;
  }
  data.conditionGroup.conditions.sort(
    (a, b) => b.conditionResult - a.conditionResult
  );
  return isDeepStrictEqual(
    { ...data, dataSources: [data.dataSources[0].queryObj.snubaQuery] },
    desired(p, data)
  );
};

export const lookup = (p: Props) =>
  Effect.gen(function* findResource() {
    const { projectId, settings } = p.resource;
    const all = yield* projectDetectors(p.org, projectId, row);
    const found = all.filter(
      (entry) => entry.projectId === projectId && entry.name === settings.name
    );
    if (found.length > 1) {
      return yield* problem(p, "multiple matches in Sentry");
    }
    return found[0];
  });

export const check = (
  p: Props,
  remoteId: string,
  live: z.infer<typeof row> | undefined
) =>
  live?.id === remoteId &&
  live.projectId === p.resource.projectId &&
  matches(p, live)
    ? Effect.succeed(live)
    : Effect.fail(
        problem(
          p,
          `Sentry differs from the expected settings for ID ${remoteId}. Check for a missing, replaced or edited resource.`
        )
      );

export const discover = (p: Props) =>
  Effect.gen(function* findExisting() {
    const live = yield* lookup(p);
    if (p.resource.adopt === true) {
      yield* check(p, p.resource.remoteId, live);
      return { id: p.resource.remoteId, created: false };
    }
    if (live) {
      return yield* problem(
        p,
        `already exists. To adopt it, match its settings and set adopt: true, remoteId: "${live.id}".`
      );
    }
    return live;
  });

export const write = (p: Props, current?: z.infer<typeof row>) =>
  Effect.gen(function* writeSettings() {
    const { projectId } = p.resource;
    const remoteId = current?.id;
    const fields = desired(p, current ? metric.parse(current) : undefined);
    const createPath = `/organizations/${p.org}/projects/${projectId}/detectors/`;
    const body = {
      ...fields,
      dataSources: fields.dataSources.map((source) => ({
        ...source,
        queryType: 1,
      })),
    };
    const saved = yield* call(
      row,
      remoteId === undefined ? "POST" : "PUT",
      remoteId === undefined ? createPath : item(p, remoteId),
      body
    ).pipe(Effect.flatMap((value) => must(value, identity(p))));
    yield* check(p, remoteId ?? saved.id, saved);
    return saved.id;
  });

export const remove = (p: Props, remoteId: string) =>
  call(z.unknown(), "DELETE", item(p, remoteId)).pipe(Effect.asVoid);
// sentry-manual-end
