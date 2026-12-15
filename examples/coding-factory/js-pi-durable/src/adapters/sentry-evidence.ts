// Turns Sentry's event and logs into the evidence the agents read (PRD 7.1, 9.4): the error,
// its in-app frames with their source lines, the tags, and the logs of the same trace. Sentry's
// event body is large; the agents get the parts a person reading the issue would look at.
import * as Schema from "effect/Schema";

import type {
  EvidenceBundle,
  EvidenceSignalKind,
  TicketKey,
} from "../core/factory-types.ts";
import type { MonitorEvidence } from "../core/monitor.ts";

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

export function monitorOf(
  event: Record<string, unknown>
): MonitorEvidence | undefined {
  const decoded = Schema.decodeUnknownOption(Occurrence)(event.occurrence);
  if (decoded._tag === "None") {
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
  const signal = query.eventTypes.includes("trace_item_log")
    ? "logs"
    : query.eventTypes.includes("trace_item_metric")
      ? "metrics"
      : "spans";
  return {
    reading: {
      // The function name is public. Its arguments can include private attributes.
      aggregate: query.aggregate.match(/^([a-zA-Z0-9_]{1,24})\(/)?.[1],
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
}
// sentry-manual-end

/** Frames kept per exception, innermost last, as Sentry shows them. */
const MAX_FRAMES = 20;

interface RawFrame {
  readonly filename?: string;
  readonly absPath?: string;
  readonly function?: string;
  readonly lineNo?: number;
  readonly colNo?: number;
  readonly inApp?: boolean;
  readonly context?: readonly (readonly [number, string])[];
}

interface RawException {
  readonly type?: string;
  readonly value?: string;
  readonly stacktrace?: { readonly frames?: readonly RawFrame[] } | null;
}

/** The parts of Sentry's latest-event body the agents read. */
export function slimEvent(
  event: Record<string, unknown>
): Record<string, unknown> {
  const entries =
    (event.entries as readonly { type: string; data: unknown }[] | undefined) ??
    [];
  const exceptions = entries
    .filter((entry) => entry.type === "exception")
    .flatMap(
      (entry) =>
        (entry.data as { values?: readonly RawException[] }).values ?? []
    )
    .map((exception) => ({
      type: exception.type,
      value: exception.value,
      frames: (exception.stacktrace?.frames ?? [])
        .slice(-MAX_FRAMES)
        .map((frame) => ({
          file: frame.filename ?? frame.absPath,
          function: frame.function,
          line: frame.lineNo,
          inApp: frame.inApp ?? false,
          ...(frame.inApp && frame.context
            ? {
                source: frame.context.map(([line, text]) => `${line}: ${text}`),
              }
            : {}),
        })),
    }));
  const message = entries.find((entry) => entry.type === "message")?.data as
    | { formatted?: string }
    | undefined;
  const tags =
    (event.tags as readonly { key: string; value: string }[] | undefined) ?? [];
  return {
    eventId: event.eventID ?? event.id,
    title: event.title,
    dateCreated: event.dateCreated,
    platform: event.platform,
    ...(message?.formatted ? { message: message.formatted } : {}),
    exceptions,
    tags: Object.fromEntries(tags.map((tag) => [tag.key, tag.value])),
    release:
      (event.release as { version?: string } | null | undefined)?.version ??
      null,
  };
}

/** The trace id Sentry recorded on the event, if the app was traced. */
export function traceIdOf(event: Record<string, unknown>): string | undefined {
  const trace = (
    event.contexts as { trace?: { trace_id?: unknown } } | undefined
  )?.trace;
  return typeof trace?.trace_id === "string" &&
    /^[0-9a-f]{32}$/.test(trace.trace_id)
    ? trace.trace_id
    : undefined;
}

export function evidenceBundle(input: {
  readonly ticketKey: TicketKey;
  readonly title: string;
  readonly issueUrl: string;
  readonly event: Record<string, unknown> | null;
  readonly traceId: string | undefined;
  readonly logs: readonly Record<string, unknown>[] | null;
  readonly monitor?: MonitorEvidence;
  readonly trend?: readonly Record<string, unknown>[] | null;
}): EvidenceBundle {
  const missingSignals: EvidenceSignalKind[] = ["release", "replay"];
  if (!input.trend?.length) {
    missingSignals.unshift("trend");
  }
  if (!input.event) {
    missingSignals.unshift("event");
  }
  if (!input.traceId) {
    missingSignals.push("trace");
  }
  if (!input.logs?.length) {
    missingSignals.push("logs");
  }
  return {
    ticketKey: input.ticketKey,
    issueTitle: input.title,
    issueUrl: input.issueUrl,
    ...(input.monitor ? { monitor: input.monitor } : {}),
    trend: input.trend?.length ? input.trend : null,
    latestEvent: input.event ? slimEvent(input.event) : null,
    trace: input.traceId ? { traceId: input.traceId } : null,
    logs: input.logs?.length ? input.logs : null,
    suspectRelease: null,
    replay: null,
    missingSignals,
  };
}
