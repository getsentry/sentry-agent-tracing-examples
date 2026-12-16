import type { CapturedEvent, CapturedLog } from "../receiver/types.ts";
import { isAiSpan, type SpanTree } from "./tree.ts";
import type { HostedOutcome } from "./types.ts";

const conversationKey = "gen_ai.conversation.id";
type Dataset = "errors" | "logs";
type Event = Partial<CapturedEvent>;
type Log = Partial<CapturedLog>;

export function turnSignals(tree: SpanTree, records: (Event | Log)[]) {
  const windows = tree.turns.map(turn => ({
    start: Math.min(...turn.spans.map(s => s.start_timestamp)),
    end: Math.max(...turn.spans.map(s => s.timestamp)),
  }));
  const conversations = new Map<string, string | undefined>();
  for (const turn of tree.turns) {
    const ids = new Set(turn.spans.filter(isAiSpan).map(s => s.data[conversationKey])
      .filter((id): id is string => typeof id === "string" && id.trim() !== ""));
    for (const trace of turn.traceIds) conversations.set(trace, ids.size === 1 ? [...ids][0] : undefined);
  }
  let unbound = 0;
  const signals = records.flatMap(record => {
    const trace = record.trace_id;
    if (!trace || !conversations.has(trace)) {
      const time = record.timestamp;
      if (time === undefined || windows.some(w => !(time < w.start || time > w.end))) unbound++;
      return [];
    }
    const sent = "tags" in record ? record.tags?.[conversationKey] : "attributes" in record ? record.attributes?.[conversationKey] : undefined;
    return [{
      trace, expected: conversations.get(trace), sent,
      eventId: "event_id" in record ? record.event_id?.replaceAll("-", "").toLowerCase() : undefined,
      timestamp: record.timestamp,
    }];
  });
  return { signals, unbound };
}

type Row = Record<string, unknown>;
type Query = (dataset: Dataset, fields: string[], search: string) => Promise<Row[]>;

export async function searchSignals(
  dataset: Dataset,
  signals: ReturnType<typeof turnSignals>["signals"],
  query: Query,
  logHasId: (trace: string, id: string, expected: string) => Promise<boolean>,
): Promise<HostedOutcome> {
  let found = 0;
  let matched = 0;
  let detailOnly = 0;
  let ambiguous = 0;
  for (const [trace, group] of Map.groupBy(signals, s => s.trace)) {
    const fields = ["id", "trace"];
    if (dataset === "logs") fields.push("timestamp_precise");
    const filter = `trace:${trace}`;
    const expected = group[0].expected;
    const condition = expected ? `${conversationKey}:${JSON.stringify(expected)}` : `has:${conversationKey}`;
    const rows = await query(dataset, fields, filter);
    const hits = await query(dataset, ["id", "trace"], `${filter} ${condition}`);
    const ids = new Set(hits.filter(r => r.trace === trace).map(r => r.id));
    for (const signal of group) {
      // Log IDs are assigned at ingestion. The SDK sends seconds and Discover returns nanoseconds rounded to microseconds.
      const index = rows.findIndex(r => r.trace === trace && typeof r.id === "string" && (dataset === "errors"
        ? r.id === signal.eventId
        : signal.timestamp !== undefined && Math.abs(Number(r.timestamp_precise) / 1e9 - signal.timestamp) <= 0.000001));
      if (index < 0) continue;
      const [row] = rows.splice(index, 1);
      found++;
      if (ids.has(row.id)) {
        if (expected) matched++;
        else ambiguous++;
      } else if (dataset === "logs" && expected && signal.sent === expected && await logHasId(trace, String(row.id), expected)) {
        detailOnly++;
      }
    }
  }
  const detail = [
    `${found}/${signals.length} ${dataset} on turn traces`,
    ...(found ? [`${matched}/${found} found by conversation ID`] : []),
    ...(detailOnly ? [`${detailOnly} with the ID only in log details`] : []),
    ...(ambiguous ? [`${ambiguous} without a unique turn ID to compare`] : []),
  ];
  const status = !signals.length || found !== signals.length || ambiguous ? "inconclusive" : matched === found ? "pass" : "gap";
  return { status, detail: detail.join(", ") };
}
