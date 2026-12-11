// Envelope parsing derived from getsentry/testing-ai-sdk-integrations (commit 679dea2, MIT).
import type {
  CapturedCheckIn,
  CapturedEvent,
  CapturedLog,
  CapturedSpan,
  SpanLink,
} from "./types.ts";

export interface ParsedEnvelope {
  spans: CapturedSpan[];
  events: CapturedEvent[];
  logs: CapturedLog[];
  checkIns: CapturedCheckIn[];
  failures: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJson(raw: string, label: string): unknown {
  try {
    return JSON.parse(raw);
  } catch (error) {
    throw new Error(`invalid ${label} JSON`, { cause: error });
  }
}

function parseTimestamp(value: unknown): number | undefined {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value !== "string" || value.trim() === "") return undefined;
  const numeric = Number(value);
  if (Number.isFinite(numeric)) return numeric;
  const milliseconds = Date.parse(value);
  return Number.isFinite(milliseconds) ? milliseconds / 1_000 : undefined;
}

function unwrapTypedAttributes(raw: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!isRecord(raw)) return out;
  for (const [key, attribute] of Object.entries(raw)) {
    out[key] =
      isRecord(attribute) && "value" in attribute ? attribute.value : attribute;
  }
  return out;
}

function parseLinks(raw: unknown): SpanLink[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const links: SpanLink[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const traceId = typeof item.trace_id === "string" ? item.trace_id : undefined;
    const spanId = typeof item.span_id === "string" ? item.span_id : undefined;
    if (!traceId || !spanId) continue;
    links.push({
      trace_id: traceId,
      span_id: spanId,
      ...(isRecord(item.attributes)
        ? { attributes: unwrapTypedAttributes(item.attributes) }
        : {}),
    });
  }
  return links.length > 0 ? links : undefined;
}

function normalizeTags(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (Array.isArray(raw)) {
    for (const pair of raw) {
      if (Array.isArray(pair) && pair.length >= 2 && typeof pair[0] === "string") {
        out[pair[0]] = String(pair[1]);
      }
    }
    return out;
  }
  if (isRecord(raw)) {
    for (const [key, val] of Object.entries(raw)) {
      if (val !== undefined && val !== null) {
        out[key] = String(val);
      }
    }
  }
  return out;
}

function legacySpanToCapturedSpan(value: unknown): CapturedSpan | undefined {
  if (!isRecord(value)) return undefined;
  const startTimestamp = parseTimestamp(value.start_timestamp);
  const endTimestamp = parseTimestamp(value.timestamp);
  if (
    typeof value.span_id !== "string" ||
    typeof value.trace_id !== "string" ||
    startTimestamp === undefined ||
    endTimestamp === undefined
  ) {
    return undefined;
  }
  const data = isRecord(value.data) ? { ...value.data } : {};
  return {
    span_id: value.span_id,
    trace_id: value.trace_id,
    parent_span_id:
      typeof value.parent_span_id === "string" ? value.parent_span_id : undefined,
    op: typeof value.op === "string" ? value.op : "",
    description:
      typeof value.description === "string" ? value.description : undefined,
    start_timestamp: startTimestamp,
    timestamp: endTimestamp,
    data,
    tags: isRecord(value.tags) ? value.tags : undefined,
    status: typeof value.status === "string" ? value.status : undefined,
    links: parseLinks(value.links),
    source: "transaction",
  };
}

function v2SpanToCapturedSpan(value: unknown): CapturedSpan | undefined {
  if (!isRecord(value)) return undefined;
  const data = unwrapTypedAttributes(value.attributes);
  const startTimestamp = parseTimestamp(value.start_timestamp);
  const endTimestamp = parseTimestamp(value.end_timestamp ?? value.timestamp);
  if (
    typeof value.span_id !== "string" ||
    typeof value.trace_id !== "string" ||
    startTimestamp === undefined ||
    endTimestamp === undefined
  ) {
    return undefined;
  }
  return {
    span_id: value.span_id,
    trace_id: value.trace_id,
    parent_span_id:
      typeof value.parent_span_id === "string" ? value.parent_span_id : undefined,
    op: typeof data["sentry.op"] === "string" ? data["sentry.op"] : "",
    description: typeof value.name === "string" ? value.name : undefined,
    start_timestamp: startTimestamp,
    timestamp: endTimestamp,
    data,
    status: typeof value.status === "string" ? value.status : undefined,
    is_segment: typeof value.is_segment === "boolean" ? value.is_segment : undefined,
    links: parseLinks(value.links),
    source: "span.v2",
  };
}

function embeddedTransactionSpan(
  body: Record<string, unknown>,
): CapturedSpan | undefined {
  const directSpan = legacySpanToCapturedSpan(body);
  if (directSpan) return directSpan;
  if (!isRecord(body.contexts) || !isRecord(body.contexts.trace)) {
    return undefined;
  }
  const trace = body.contexts.trace;
  const startTimestamp = parseTimestamp(body.start_timestamp);
  const endTimestamp = parseTimestamp(body.timestamp);
  if (
    typeof trace.span_id !== "string" ||
    typeof trace.trace_id !== "string" ||
    startTimestamp === undefined ||
    endTimestamp === undefined
  ) {
    return undefined;
  }
  let op = "";
  if (typeof trace.op === "string") op = trace.op;
  else if (typeof body.op === "string") op = body.op;
  let description: string | undefined;
  if (typeof body.transaction === "string") description = body.transaction;
  else if (typeof trace.description === "string") {
    description = trace.description;
  }

  const data = isRecord(trace.data) ? { ...trace.data } : {};
  const user = isRecord(body.user) ? body.user : undefined;
  if (user) {
    if (user.id !== undefined && data["user.id"] === undefined) data["user.id"] = user.id;
    if (user.email !== undefined && data["user.email"] === undefined) data["user.email"] = user.email;
    if (user.username !== undefined && data["user.name"] === undefined) data["user.name"] = user.username;
  }

  return {
    span_id: trace.span_id,
    trace_id: trace.trace_id,
    parent_span_id:
      typeof trace.parent_span_id === "string" ? trace.parent_span_id : undefined,
    op,
    description,
    start_timestamp: startTimestamp,
    timestamp: endTimestamp,
    data,
    tags: isRecord(body.tags) ? body.tags : undefined,
    status: typeof trace.status === "string" ? trace.status : undefined,
    is_segment: true,
    links: parseLinks(trace.links),
    user,
    source: "transaction",
  };
}

function parseEventItem(body: Record<string, unknown>): CapturedEvent | undefined {
  // Ignore transaction-typed payloads inside event items if any.
  if (body.type === "transaction") return undefined;

  const trace = isRecord(body.contexts) && isRecord(body.contexts.trace)
    ? body.contexts.trace
    : undefined;
  const exceptionValues =
    isRecord(body.exception) && Array.isArray(body.exception.values)
      ? body.exception.values
          .filter(isRecord)
          .map((v) => ({
            type: typeof v.type === "string" ? v.type : undefined,
            value: typeof v.value === "string" ? v.value : undefined,
          }))
      : undefined;
  let message = typeof body.message === "string" ? body.message : undefined;
  if (!message && isRecord(body.logentry) && typeof body.logentry.formatted === "string") {
    message = body.logentry.formatted;
  }
  const breadcrumbs =
    isRecord(body.breadcrumbs) && Array.isArray(body.breadcrumbs.values)
      ? body.breadcrumbs.values
      : Array.isArray(body.breadcrumbs)
        ? body.breadcrumbs
        : undefined;

  return {
    event_id: typeof body.event_id === "string" ? body.event_id : undefined,
    timestamp: parseTimestamp(body.timestamp),
    level: typeof body.level === "string" ? body.level : undefined,
    message,
    exception_values: exceptionValues,
    tags: normalizeTags(body.tags),
    trace_id: typeof trace?.trace_id === "string" ? trace.trace_id : undefined,
    span_id: typeof trace?.span_id === "string" ? trace.span_id : undefined,
    user: isRecord(body.user) ? body.user : undefined,
    breadcrumbs,
    extra: isRecord(body.extra) ? body.extra : undefined,
  };
}

function parseLogEntry(raw: Record<string, unknown>): CapturedLog {
  const attributes = unwrapTypedAttributes(raw.attributes);
  const bodyStr =
    typeof raw.body === "string"
      ? raw.body
      : isRecord(raw.body) && typeof raw.body.message === "string"
        ? raw.body.message
        : undefined;
  return {
    timestamp: parseTimestamp(raw.timestamp),
    trace_id: typeof raw.trace_id === "string" ? raw.trace_id : undefined,
    span_id: typeof raw.span_id === "string" ? raw.span_id : undefined,
    severity_text:
      typeof raw.severity_text === "string"
        ? raw.severity_text
        : typeof raw.level === "string"
          ? raw.level
          : undefined,
    severity_number:
      typeof raw.severity_number === "number" ? raw.severity_number : undefined,
    body: bodyStr,
    attributes,
  };
}

function parseCheckInItem(body: Record<string, unknown>): CapturedCheckIn {
  const trace = isRecord(body.contexts) && isRecord(body.contexts.trace)
    ? body.contexts.trace
    : undefined;
  return {
    check_in_id: typeof body.check_in_id === "string" ? body.check_in_id : undefined,
    monitor_slug: typeof body.monitor_slug === "string" ? body.monitor_slug : undefined,
    status: typeof body.status === "string" ? body.status : undefined,
    duration: typeof body.duration === "number" ? body.duration : undefined,
    trace_id: typeof trace?.trace_id === "string" ? trace.trace_id : undefined,
  };
}

function parseItem(
  headerValue: unknown,
  bodyValue: unknown,
  out: ParsedEnvelope,
): void {
  if (!isRecord(headerValue) || !isRecord(bodyValue)) return;
  const itemType = headerValue.type;

  if (
    itemType === "span" &&
    typeof headerValue.content_type === "string" &&
    headerValue.content_type.includes("span.v2") &&
    Array.isArray(bodyValue.items)
  ) {
    for (const item of bodyValue.items) {
      const span = v2SpanToCapturedSpan(item);
      if (span) out.spans.push(span);
    }
    return;
  }

  if (itemType === "transaction" || itemType === "span") {
    const user = isRecord(bodyValue.user) ? bodyValue.user : undefined;
    if (Array.isArray(bodyValue.spans)) {
      for (const value of bodyValue.spans) {
        const span = legacySpanToCapturedSpan(value);
        if (span) {
          if (user) span.user = user;
          out.spans.push(span);
        }
      }
    }
    const txSpan = embeddedTransactionSpan(bodyValue);
    if (txSpan) out.spans.push(txSpan);
    return;
  }

  if (itemType === "event") {
    const event = parseEventItem(bodyValue);
    if (event) out.events.push(event);
    return;
  }

  if (itemType === "log") {
    if (Array.isArray(bodyValue.items)) {
      for (const item of bodyValue.items) {
        if (isRecord(item)) out.logs.push(parseLogEntry(item));
      }
    } else {
      out.logs.push(parseLogEntry(bodyValue));
    }
    return;
  }

  if (itemType === "check_in") {
    out.checkIns.push(parseCheckInItem(bodyValue));
  }
}

function readLine(buf: Buffer, offset: number): { line: string; nextOffset: number } | undefined {
  if (offset >= buf.length) return undefined;
  const nlIndex = buf.indexOf(0x0a, offset);
  if (nlIndex === -1) {
    return {
      line: buf.subarray(offset).toString("utf8").replace(/\r$/, ""),
      nextOffset: buf.length,
    };
  }
  return {
    line: buf.subarray(offset, nlIndex).toString("utf8").replace(/\r$/, ""),
    nextOffset: nlIndex + 1,
  };
}

function skipOptionalNewlines(buf: Buffer, offset: number): number {
  let cursor = offset;
  while (cursor < buf.length && (buf[cursor] === 0x0a || buf[cursor] === 0x0d)) {
    cursor++;
  }
  return cursor;
}

export function parseEnvelopeBuffer(buf: Buffer): ParsedEnvelope {
  const out: ParsedEnvelope = {
    spans: [],
    events: [],
    logs: [],
    checkIns: [],
    failures: [],
  };
  if (buf.length === 0 || buf.toString("utf8").trim() === "") {
    out.failures.push("Received an empty Sentry envelope.");
    return out;
  }

  let offset = skipOptionalNewlines(buf, 0);
  const headerLine = readLine(buf, offset);
  if (!headerLine) {
    out.failures.push("Received an empty Sentry envelope.");
    return out;
  }
  offset = headerLine.nextOffset;

  let envelopeHeader: unknown;
  try {
    envelopeHeader = parseJson(headerLine.line, "envelope header");
  } catch {
    out.failures.push("Failed to parse Sentry envelope header.");
    return out;
  }

  let itemIndex = 0;
  while (offset < buf.length) {
    offset = skipOptionalNewlines(buf, offset);
    if (offset >= buf.length) break;
    itemIndex++;

    const itemHeaderLine = readLine(buf, offset);
    if (!itemHeaderLine || itemHeaderLine.line.trim() === "") break;
    offset = itemHeaderLine.nextOffset;

    let itemHeader: unknown;
    try {
      itemHeader = parseJson(itemHeaderLine.line, `item ${itemIndex} header`);
    } catch (error) {
      out.failures.push(
        `Failed to parse Sentry envelope item ${itemIndex}: ${error instanceof Error ? error.message : String(error)}`,
      );
      break;
    }

    let payloadText: string;
    const lengthValue =
      isRecord(itemHeader) && typeof itemHeader.length === "number"
        ? itemHeader.length
        : undefined;

    if (lengthValue !== undefined && Number.isInteger(lengthValue) && lengthValue >= 0) {
      if (offset + lengthValue > buf.length) {
        out.failures.push(
          `Failed to parse Sentry envelope item ${itemIndex}: declared length ${lengthValue} exceeds envelope size`,
        );
        break;
      }
      payloadText = buf.subarray(offset, offset + lengthValue).toString("utf8");
      offset += lengthValue;
      if (offset < buf.length && buf[offset] === 0x0d) offset++;
      if (offset < buf.length && buf[offset] === 0x0a) offset++;
    } else {
      const payloadLine = readLine(buf, offset);
      if (!payloadLine) {
        out.failures.push(`Failed to parse Sentry envelope item ${itemIndex}: envelope item body is missing`);
        break;
      }
      payloadText = payloadLine.line;
      offset = payloadLine.nextOffset;
    }

    const itemType = isRecord(itemHeader) ? itemHeader.type : undefined;
    // Skip non-JSON binary items like attachments safely.
    if (itemType === "attachment" || itemType === "replay_recording") {
      continue;
    }

    try {
      const itemBody = parseJson(payloadText, `item ${itemIndex} body`);
      // sentry-php writes an event's id only in the envelope header.
      if (itemType === "event" && isRecord(itemBody) && isRecord(envelopeHeader)) itemBody.event_id ??= envelopeHeader.event_id;
      parseItem(itemHeader, itemBody, out);
    } catch (error) {
      out.failures.push(
        `Failed to parse Sentry envelope item ${itemIndex}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  return out;
}

export function parseEnvelope(body: string): ParsedEnvelope {
  return parseEnvelopeBuffer(Buffer.from(body, "utf8"));
}
