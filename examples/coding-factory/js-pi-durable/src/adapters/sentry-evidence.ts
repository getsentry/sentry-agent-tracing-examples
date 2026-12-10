// Turns Sentry's event and logs into the evidence the agents read (PRD 7.1, 9.4): the error,
// its in-app frames with their source lines, the tags, and the logs of the same trace. Sentry's
// event body is large; the agents get the parts a person reading the issue would look at.
import type { EvidenceBundle, EvidenceSignalKind, TicketKey } from "../core/factory-types.ts";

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
export function slimEvent(event: Record<string, unknown>): Record<string, unknown> {
  const entries = (event.entries as readonly { type: string; data: unknown }[] | undefined) ?? [];
  const exceptions = entries
    .filter((entry) => entry.type === "exception")
    .flatMap((entry) => ((entry.data as { values?: readonly RawException[] }).values ?? []))
    .map((exception) => ({
      type: exception.type,
      value: exception.value,
      frames: (exception.stacktrace?.frames ?? []).slice(-MAX_FRAMES).map((frame) => ({
        file: frame.filename ?? frame.absPath,
        function: frame.function,
        line: frame.lineNo,
        inApp: frame.inApp ?? false,
        ...(frame.inApp && frame.context ? { source: frame.context.map(([line, text]) => `${line}: ${text}`) } : {}),
      })),
    }));
  const message = entries.find((entry) => entry.type === "message")?.data as { formatted?: string } | undefined;
  const tags = (event.tags as readonly { key: string; value: string }[] | undefined) ?? [];
  return {
    eventId: event.eventID ?? event.id,
    title: event.title,
    dateCreated: event.dateCreated,
    platform: event.platform,
    ...(message?.formatted ? { message: message.formatted } : {}),
    exceptions,
    tags: Object.fromEntries(tags.map((tag) => [tag.key, tag.value])),
    release: (event.release as { version?: string } | null | undefined)?.version ?? null,
  };
}

/** The trace id Sentry recorded on the event, if the app was traced. */
export function traceIdOf(event: Record<string, unknown>): string | undefined {
  const trace = (event.contexts as { trace?: { trace_id?: unknown } } | undefined)?.trace;
  return typeof trace?.trace_id === "string" && /^[0-9a-f]{32}$/.test(trace.trace_id) ? trace.trace_id : undefined;
}

export function evidenceBundle(input: {
  readonly ticketKey: TicketKey;
  readonly title: string;
  readonly issueUrl: string;
  readonly event: Record<string, unknown> | null;
  readonly traceId: string | undefined;
  readonly logs: readonly Record<string, unknown>[] | null;
}): EvidenceBundle {
  // Trend, suspect release and replay come with the instrument loop; Step 3b reads the event and its trace's logs.
  const missingSignals: EvidenceSignalKind[] = ["trend", "release", "replay"];
  if (!input.event) missingSignals.unshift("event");
  if (!input.traceId) missingSignals.push("trace");
  if (!input.logs?.length) missingSignals.push("logs");
  return {
    ticketKey: input.ticketKey,
    issueTitle: input.title,
    issueUrl: input.issueUrl,
    latestEvent: input.event ? slimEvent(input.event) : null,
    trace: input.traceId ? { traceId: input.traceId } : null,
    logs: input.logs?.length ? input.logs : null,
    trend: null,
    suspectRelease: null,
    replay: null,
    missingSignals,
  };
}
