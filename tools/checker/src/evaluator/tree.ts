import { loadConventions } from "../conventions/load.ts";
import type { CapturedEvent, CapturedLog, CapturedSpan, SpanLink } from "../receiver/types.ts";

export interface LogicalTurn {
  id: string;
  traceIds: Set<string>;
  spans: CapturedSpan[];
  roots: CapturedSpan[];
  earliestStart: number;
  events: CapturedEvent[];
  logs: CapturedLog[];
}

export interface SpanTree {
  spans: CapturedSpan[];
  byKey: Map<string, CapturedSpan>;
  childrenOf: Map<string, CapturedSpan[]>;
  traces: Map<string, CapturedSpan[]>;
  aiTraces: Map<string, CapturedSpan[]>;
  missingParentSpans: CapturedSpan[];
  turns: LogicalTurn[];
}

/** A scenario where the model provider fails: `provider-error`, or a variant such as `provider-error-zdr`. */
export function isProviderErrorScenario(scenarioName: string): boolean {
  return scenarioName === "provider-error" || scenarioName.startsWith("provider-error-");
}

export function spanKey(traceId: string, spanId: string): string {
  return `${traceId}:${spanId}`;
}

function getStringAttr(span: CapturedSpan, key: string): string | undefined {
  const val = span.data[key];
  return typeof val === "string" && val.trim() !== "" ? val : undefined;
}

export function getOperationName(span: CapturedSpan): string | undefined {
  return getStringAttr(span, "gen_ai.operation.name");
}

export function isAiSpan(span: CapturedSpan): boolean {
  return getOperationName(span) !== undefined || span.op.startsWith("gen_ai.");
}

export function isModelCallSpan(span: CapturedSpan): boolean {
  const conventions = loadConventions();
  const modelCallOps = new Set(conventions.modelCallOperations);
  const opName = getOperationName(span);
  if (opName && modelCallOps.has(opName)) return true;
  if (span.op.startsWith("gen_ai.")) {
    const suffix = span.op.slice("gen_ai.".length);
    return modelCallOps.has(suffix);
  }
  return false;
}

export function isAgentSpan(span: CapturedSpan): boolean {
  return getOperationName(span) === "invoke_agent" || span.op === "gen_ai.invoke_agent";
}

export function isToolSpan(span: CapturedSpan): boolean {
  return getOperationName(span) === "execute_tool" || span.op === "gen_ai.execute_tool";
}

export function isEmbeddingsSpan(span: CapturedSpan): boolean {
  return getOperationName(span) === "embeddings" || span.op === "gen_ai.embeddings";
}

export function isDecideSpan(span: CapturedSpan): boolean {
  const opName = getOperationName(span);
  return (
    opName === "decide" ||
    opName === "evaluate" ||
    span.op === "gen_ai.decide" ||
    span.op === "gen_ai.evaluate"
  );
}

export function isErrorStatus(span: CapturedSpan): boolean {
  if (!span.status) return false;
  const s = span.status.toLowerCase();
  return s !== "ok" && s !== "unset" && s !== "0" && s !== "1";
}

export function isDbSpan(span: CapturedSpan): boolean {
  return (
    span.op === "db" ||
    span.op.startsWith("db.") ||
    span.data["db.system.name"] !== undefined ||
    span.data["db.system"] !== undefined
  );
}

export function isHttpClientSpan(span: CapturedSpan): boolean {
  return span.op === "http.client" || span.op.startsWith("http.client.");
}

function mergeDefinedRecord(
  existing: Record<string, unknown> | undefined,
  incoming: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!existing && !incoming) return undefined;
  const merged: Record<string, unknown> = {};
  if (existing) {
    for (const [k, v] of Object.entries(existing)) {
      if (v !== undefined) merged[k] = v;
    }
  }
  if (incoming) {
    for (const [k, v] of Object.entries(incoming)) {
      if (v !== undefined) merged[k] = v;
    }
  }
  return merged;
}

function mergeSpanLinks(
  existing: SpanLink[] | undefined,
  incoming: SpanLink[] | undefined,
): SpanLink[] | undefined {
  if (!existing?.length && !incoming?.length) return undefined;
  const byKey = new Map<string, SpanLink>();
  for (const link of existing ?? []) {
    const attrs = mergeDefinedRecord(link.attributes, undefined);
    byKey.set(spanKey(link.trace_id, link.span_id), {
      trace_id: link.trace_id,
      span_id: link.span_id,
      ...(attrs ? { attributes: attrs } : {}),
    });
  }
  for (const link of incoming ?? []) {
    const key = spanKey(link.trace_id, link.span_id);
    const prev = byKey.get(key);
    const attrs = mergeDefinedRecord(prev?.attributes, link.attributes);
    byKey.set(key, {
      trace_id: link.trace_id,
      span_id: link.span_id,
      ...(attrs ? { attributes: attrs } : {}),
    });
  }
  return [...byKey.values()];
}

export function deduplicateSpans(rawSpans: CapturedSpan[]): CapturedSpan[] {
  const map = new Map<string, CapturedSpan>();
  for (const span of rawSpans) {
    const key = spanKey(span.trace_id, span.span_id);
    const existing = map.get(key);
    if (!existing) {
      const tags = mergeDefinedRecord(span.tags, undefined);
      const user = mergeDefinedRecord(span.user, undefined);
      const links = mergeSpanLinks(span.links, undefined);
      map.set(key, {
        ...span,
        data: mergeDefinedRecord(span.data, undefined) ?? {},
        ...(tags ? { tags } : {}),
        ...(user ? { user } : {}),
        ...(links ? { links } : {}),
      });
    } else {
      const tags = mergeDefinedRecord(existing.tags, span.tags);
      const user = mergeDefinedRecord(existing.user, span.user);
      const links = mergeSpanLinks(existing.links, span.links);
      map.set(key, {
        ...existing,
        ...span,
        parent_span_id: span.parent_span_id || existing.parent_span_id,
        data: mergeDefinedRecord(existing.data, span.data) ?? {},
        tags,
        user,
        links,
        is_segment: span.is_segment ?? existing.is_segment,
        op: span.op || existing.op,
        description: span.description ?? existing.description,
        status: span.status ?? existing.status,
      });
    }
  }
  return [...map.values()].sort((a, b) => a.start_timestamp - b.start_timestamp);
}

export function findAncestors(span: CapturedSpan, byKey: Map<string, CapturedSpan>): CapturedSpan[] {
  const ancestors: CapturedSpan[] = [];
  const visited = new Set<string>([spanKey(span.trace_id, span.span_id)]);
  let current: CapturedSpan | undefined = span;
  while (current?.parent_span_id) {
    const parentKey = spanKey(current.trace_id, current.parent_span_id);
    if (visited.has(parentKey)) break;
    visited.add(parentKey);
    const parent = byKey.get(parentKey);
    if (!parent) break;
    ancestors.push(parent);
    current = parent;
  }
  return ancestors;
}

export function nearestAncestor(
  span: CapturedSpan,
  byKey: Map<string, CapturedSpan>,
  predicate: (s: CapturedSpan) => boolean,
): CapturedSpan | undefined {
  return findAncestors(span, byKey).find(predicate);
}

export function getTraceRoots(traceSpans: CapturedSpan[], byKey: Map<string, CapturedSpan>): CapturedSpan[] {
  return traceSpans.filter((s) => {
    if (!s.parent_span_id) return true;
    return !byKey.has(spanKey(s.trace_id, s.parent_span_id));
  });
}

/**
 * The agent runs in a trace that no other agent run started. An agent that continues the trace of
 * the code that submitted its input has that code's spans above it.
 */
export function getTopAgentSpans(traceSpans: CapturedSpan[], byKey: Map<string, CapturedSpan>): CapturedSpan[] {
  return traceSpans.filter((s) => isAgentSpan(s) && !nearestAncestor(s, byKey, isAgentSpan));
}

function findTraceJoinValue(
  traceSpans: CapturedSpan[],
  roots: CapturedSpan[],
  joinAttr: string | undefined,
): string | undefined {
  if (!joinAttr) return undefined;
  for (const root of roots) {
    const val = root.data[joinAttr];
    if (typeof val === "string" && val.trim() !== "") return val;
  }
  for (const s of traceSpans) {
    const val = s.data[joinAttr];
    if (typeof val === "string" && val.trim() !== "") return val;
  }
  return undefined;
}

export function buildSpanTree(
  rawSpans: CapturedSpan[],
  events: CapturedEvent[],
  logs: CapturedLog[],
  options: { turnJoinAttribute?: string } = {},
): SpanTree {
  const spans = deduplicateSpans(rawSpans);
  const byKey = new Map<string, CapturedSpan>();
  const childrenOf = new Map<string, CapturedSpan[]>();
  const traces = new Map<string, CapturedSpan[]>();

  for (const s of spans) {
    byKey.set(spanKey(s.trace_id, s.span_id), s);
    let traceList = traces.get(s.trace_id);
    if (!traceList) {
      traceList = [];
      traces.set(s.trace_id, traceList);
    }
    traceList.push(s);
  }

  const missingParentSpans: CapturedSpan[] = [];
  for (const s of spans) {
    if (s.parent_span_id) {
      const parentKey = spanKey(s.trace_id, s.parent_span_id);
      if (byKey.has(parentKey)) {
        let children = childrenOf.get(parentKey);
        if (!children) {
          children = [];
          childrenOf.set(parentKey, children);
        }
        children.push(s);
      } else {
        missingParentSpans.push(s);
      }
    }
  }

  const aiTraces = new Map<string, CapturedSpan[]>();
  for (const [traceId, traceSpans] of traces.entries()) {
    if (traceSpans.some(isAiSpan)) {
      aiTraces.set(traceId, traceSpans);
    }
  }

  // Group AI traces (plus non-AI traces sharing turnJoinAttribute, e.g. webhook traces)
  // into LogicalTurns.
  const turnBuckets = new Map<
    string,
    { traceIds: Set<string>; spans: CapturedSpan[]; roots: CapturedSpan[] }
  >();

  for (const [traceId, traceSpans] of aiTraces.entries()) {
    const roots = getTraceRoots(traceSpans, byKey);
    const joinVal = findTraceJoinValue(traceSpans, roots, options.turnJoinAttribute);
    const bucketId = joinVal ? `join:${joinVal}` : `trace:${traceId}`;
    let bucket = turnBuckets.get(bucketId);
    if (!bucket) {
      bucket = { traceIds: new Set(), spans: [], roots: [] };
      turnBuckets.set(bucketId, bucket);
    }
    bucket.traceIds.add(traceId);
    bucket.spans.push(...traceSpans);
    bucket.roots.push(...roots);
  }

  if (options.turnJoinAttribute) {
    for (const [traceId, traceSpans] of traces.entries()) {
      if (aiTraces.has(traceId)) continue;
      const roots = getTraceRoots(traceSpans, byKey);
      const joinVal = findTraceJoinValue(traceSpans, roots, options.turnJoinAttribute);
      if (!joinVal) continue;
      const bucket = turnBuckets.get(`join:${joinVal}`);
      if (!bucket) continue;
      bucket.traceIds.add(traceId);
      bucket.spans.push(...traceSpans);
      bucket.roots.push(...roots);
    }
  }

  const turns: LogicalTurn[] = [];
  for (const [id, bucket] of turnBuckets.entries()) {
    bucket.spans.sort((a, b) => a.start_timestamp - b.start_timestamp);
    bucket.roots.sort((a, b) => a.start_timestamp - b.start_timestamp);
    const earliestStart =
      bucket.roots[0]?.start_timestamp ?? bucket.spans[0]?.start_timestamp ?? 0;
    const turnEvents = events.filter((e) => e.trace_id && bucket.traceIds.has(e.trace_id));
    const turnLogs = logs.filter((l) => l.trace_id && bucket.traceIds.has(l.trace_id));
    turns.push({
      id,
      traceIds: bucket.traceIds,
      spans: bucket.spans,
      roots: bucket.roots,
      earliestStart,
      events: turnEvents,
      logs: turnLogs,
    });
  }
  turns.sort((a, b) => a.earliestStart - b.earliestStart);

  return {
    spans,
    byKey,
    childrenOf,
    traces,
    aiTraces,
    missingParentSpans,
    turns,
  };
}
