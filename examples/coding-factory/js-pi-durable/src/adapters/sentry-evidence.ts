// Turns Sentry's event and logs into the evidence the agents read (PRD 7.1, 9.4): the error,
// its in-app frames with their source lines, the tags, and the logs of the same trace. Sentry's
// event body is large; the agents get the parts a person reading the issue would look at.

import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type {
  EvidenceBundle,
  EvidenceSignalKind,
  TicketKey,
} from "../core/factory-types.ts";
import type { MonitorEvidence } from "../core/monitor.ts";
import { hasText } from "../core/text.ts";

// sentry-manual: monitor-evidence
// Sentry snapshots the monitor's query and triggered conditions on the occurrence.
// Reading that snapshot also works after the operator edits the monitor.
const Query = Schema.Struct({
  dataset: Schema.Literal("events_analytics_platform"),
  eventTypes: Schema.Array(Schema.String),
  aggregate: Schema.String.check(Schema.isMaxLength(500)),
  query: Schema.String.check(Schema.isMaxLength(4096)),
  timeWindow: Schema.Number.check(
    Schema.isInt(),
    Schema.isBetween({ minimum: 1, maximum: 86_400 })
  ),
  environment: Schema.optional(Schema.NullOr(Schema.String)),
});
const Reading = Schema.NullOr(Schema.Number);
const Occurrence = Schema.Struct({
  detectionTime: Schema.optional(Schema.Union([Schema.Number, Schema.String])),
  subtitle: Schema.optional(Schema.NullOr(Schema.String)),
  evidenceData: Schema.Struct({
    dataSources: Schema.Array(
      Schema.Struct({ queryObj: Schema.Struct({ snubaQuery: Query }) })
    ),
    conditions: Schema.Array(
      Schema.Struct({ type: Schema.String, comparison: Schema.Unknown })
    ),
    value: Schema.Union([Reading, Schema.Struct({ value: Reading })]),
  }),
});

export const monitorOf = (
  event: Record<string, unknown>
): MonitorEvidence | undefined => {
  const decoded = Schema.decodeUnknownOption(Occurrence)(event.occurrence);
  if (Option.isNone(decoded)) {
    return undefined;
  }
  const { detectionTime, subtitle, evidenceData } = decoded.value;
  const { conditions, dataSources, value } = evidenceData;
  const query = dataSources[0]?.queryObj.snubaQuery;
  const time =
    typeof detectionTime === "number"
      ? detectionTime * 1000
      : Date.parse(detectionTime ?? String(event.dateCreated));
  if (!query || !Number.isFinite(time)) {
    return undefined;
  }
  const signalKind = () => {
    if (query.eventTypes.includes("trace_item_log")) {
      return "logs";
    }
    if (query.eventTypes.includes("trace_item_metric")) {
      return "metrics";
    }
    return "spans";
  };
  const signal = signalKind();
  return {
    reading: {
      // The function name is public. Its arguments can include private attributes.
      aggregate: /^(?<aggregate>[a-zA-Z0-9_]{1,24})\(/u.exec(query.aggregate)
        ?.groups?.aggregate,
      signal,
      detectedAt: new Date(time).toISOString(),
      windowSeconds: query.timeWindow,
      value: typeof value === "object" && value !== null ? value.value : value,
      // Change and anomaly conditions may have a structured comparison, not a static threshold.
      conditions: conditions
        .slice(0, 4)
        .flatMap(({ type, comparison }) =>
          typeof comparison === "number" ? [{ type, comparison }] : []
        ),
    },
    aggregate: query.aggregate,
    query: query.query,
    environment: query.environment ?? undefined,
    subtitle: subtitle?.slice(0, 500),
  };
};
// sentry-manual-end

/** Frames kept per exception, innermost last, as Sentry shows them. */
const MAX_FRAMES = 20;
// An unreadable tag, frame or context line must not erase its siblings.
const itemsOf = <A>(schema: Schema.Decoder<A>) => {
  const decode = Schema.decodeUnknownOption(schema);
  return (items: unknown): A[] =>
    Array.isArray(items)
      ? items.flatMap((item: unknown) => Option.toArray(decode(item)))
      : [];
};

const linesOf = itemsOf(Schema.Tuple([Schema.Number, Schema.String]));
const framesOf = itemsOf(
  Schema.Struct({
    filename: Schema.optional(Schema.NullOr(Schema.String)),
    absPath: Schema.optional(Schema.NullOr(Schema.String)),
    function: Schema.optional(Schema.NullOr(Schema.String)),
    lineNo: Schema.optional(Schema.NullOr(Schema.Number)),
    inApp: Schema.optional(Schema.NullOr(Schema.Boolean)),
    context: Schema.optional(Schema.Unknown),
  })
);
const exceptionsOf = itemsOf(
  Schema.Struct({
    type: Schema.optional(Schema.NullOr(Schema.String)),
    value: Schema.optional(Schema.NullOr(Schema.String)),
    stacktrace: Schema.optional(
      Schema.NullOr(Schema.Struct({ frames: Schema.optional(Schema.Unknown) }))
    ),
  })
);
const entriesOf = itemsOf(
  Schema.Struct({
    type: Schema.String,
    data: Schema.Struct({
      values: Schema.optional(Schema.Unknown),
      formatted: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  })
);
const tagsOf = itemsOf(
  Schema.Struct({ key: Schema.String, value: Schema.String })
);
const releaseOf = Schema.decodeUnknownOption(
  Schema.Struct({ version: Schema.String })
);
const traceOf = Schema.decodeUnknownOption(
  Schema.Struct({ trace: Schema.Struct({ trace_id: Schema.String }) })
);

/** The parts of Sentry's latest-event body the agents read. */
export const slimEvent = (
  event: Record<string, unknown>
): Record<string, unknown> => {
  const entries = entriesOf(event.entries);
  const exceptions = entries
    .flatMap((entry) =>
      entry.type === "exception" ? exceptionsOf(entry.data.values) : []
    )
    .map((exception) => ({
      type: exception.type,
      value: exception.value,
      frames: framesOf(exception.stacktrace?.frames)
        .slice(-MAX_FRAMES)
        .map((frame) => ({
          file: frame.filename ?? frame.absPath,
          function: frame.function,
          line: frame.lineNo,
          inApp: frame.inApp ?? false,
          ...(frame.inApp === true && Array.isArray(frame.context)
            ? {
                source: linesOf(frame.context).map(
                  ([line, text]) => `${line}: ${text}`
                ),
              }
            : {}),
        })),
    }));
  const message = entries.find((entry) => entry.type === "message")?.data
    .formatted;
  const tags = tagsOf(event.tags);
  return {
    eventId: event.eventID ?? event.id,
    title: event.title,
    dateCreated: event.dateCreated,
    platform: event.platform,
    ...(hasText(message) ? { message } : {}),
    exceptions,
    tags: Object.fromEntries(tags.map((tag) => [tag.key, tag.value])),
    release: Option.getOrUndefined(releaseOf(event.release))?.version ?? null,
  };
};

/** The trace id Sentry recorded on the event, if the app was traced. */
export const traceIdOf = (
  event: Record<string, unknown>
): string | undefined => {
  const trace = Option.getOrUndefined(traceOf(event.contexts))?.trace;
  return typeof trace?.trace_id === "string" &&
    /^[0-9a-f]{32}$/u.test(trace.trace_id)
    ? trace.trace_id
    : undefined;
};

export const evidenceBundle = (input: {
  readonly ticketKey: TicketKey;
  readonly title: string;
  readonly issueUrl: string;
  readonly event: Record<string, unknown> | null;
  readonly traceId: string | undefined;
  readonly logs: readonly Record<string, unknown>[] | null;
  readonly monitor?: MonitorEvidence;
  readonly trend?: readonly Record<string, unknown>[] | null;
}): EvidenceBundle => {
  const missingSignals: EvidenceSignalKind[] = ["release", "replay"];
  if ((input.trend?.length ?? 0) === 0) {
    missingSignals.unshift("trend");
  }
  if (!input.event) {
    missingSignals.unshift("event");
  }
  if (!hasText(input.traceId)) {
    missingSignals.push("trace");
  }
  if ((input.logs?.length ?? 0) === 0) {
    missingSignals.push("logs");
  }
  return {
    ticketKey: input.ticketKey,
    issueTitle: input.title,
    issueUrl: input.issueUrl,
    ...(input.monitor ? { monitor: input.monitor } : {}),
    trend: input.trend && input.trend.length > 0 ? input.trend : null,
    latestEvent: input.event ? slimEvent(input.event) : null,
    trace: hasText(input.traceId) ? { traceId: input.traceId } : null,
    logs: input.logs && input.logs.length > 0 ? input.logs : null,
    suspectRelease: null,
    replay: null,
    missingSignals,
  };
};
