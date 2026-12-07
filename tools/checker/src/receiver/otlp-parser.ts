import type { CapturedSpan, SpanLink } from "./types.ts";

export interface ParsedOtlp {
  spans: CapturedSpan[];
  failures: string[];
  extractedText: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeIdHex(raw: unknown, expectedBytes: number): string | undefined {
  if (raw instanceof Uint8Array) {
    const hex = Buffer.from(raw).toString("hex").toLowerCase();
    return /^0+$/.test(hex) ? undefined : hex;
  }
  if (typeof raw !== "string" || raw.trim() === "") return undefined;
  const trimmed = raw.trim();
  const expectedHexLen = expectedBytes * 2;
  if (/^[0-9a-fA-F]+$/.test(trimmed) && trimmed.length === expectedHexLen) {
    const hex = trimmed.toLowerCase();
    return /^0+$/.test(hex) ? undefined : hex;
  }
  // Support base64-encoded IDs seen in some OTLP JSON encoders.
  const decoded = Buffer.from(trimmed, "base64");
  if (decoded.length === expectedBytes) {
    const hex = decoded.toString("hex").toLowerCase();
    return /^0+$/.test(hex) ? undefined : hex;
  }
  return trimmed.toLowerCase();
}

function nanoToSeconds(raw: unknown): number | undefined {
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? raw / 1_000_000_000 : undefined;
  }
  if (typeof raw === "bigint") {
    return Number(raw) / 1_000_000_000;
  }
  if (typeof raw === "string" && /^\d+$/.test(raw)) {
    return Number(BigInt(raw)) / 1_000_000_000;
  }
  return undefined;
}

function decodeAnyValueJson(raw: unknown): unknown {
  if (!isRecord(raw)) return raw;
  if ("stringValue" in raw) return raw.stringValue;
  if ("boolValue" in raw) return raw.boolValue;
  if ("intValue" in raw) {
    const v = raw.intValue;
    return typeof v === "string" && /^-?\d+$/.test(v) ? Number(v) : v;
  }
  if ("doubleValue" in raw) return raw.doubleValue;
  if ("bytesValue" in raw) return raw.bytesValue;
  if (isRecord(raw.arrayValue) && Array.isArray(raw.arrayValue.values)) {
    return raw.arrayValue.values.map(decodeAnyValueJson);
  }
  if (isRecord(raw.kvlistValue) && Array.isArray(raw.kvlistValue.values)) {
    return decodeAttributesJson(raw.kvlistValue.values);
  }
  return raw;
}

function decodeAttributesJson(raw: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!Array.isArray(raw)) return out;
  for (const item of raw) {
    if (!isRecord(item) || typeof item.key !== "string") continue;
    out[item.key] = decodeAnyValueJson(item.value);
  }
  return out;
}

function deriveOp(attrs: Record<string, unknown>, kind: number): string {
  if (typeof attrs["sentry.op"] === "string" && attrs["sentry.op"] !== "") {
    return attrs["sentry.op"];
  }
  if (
    typeof attrs["gen_ai.operation.name"] === "string" &&
    attrs["gen_ai.operation.name"] !== ""
  ) {
    return `gen_ai.${attrs["gen_ai.operation.name"]}`;
  }
  if (attrs["db.system.name"] !== undefined || attrs["db.system"] !== undefined) {
    return "db.query";
  }
  if (
    attrs["http.request.method"] !== undefined ||
    attrs["http.method"] !== undefined
  ) {
    return kind === 2 ? "http.server" : "http.client";
  }
  if (kind === 2 && (attrs["url.path"] !== undefined || attrs["http.route"] !== undefined)) {
    return "http.server";
  }
  return "";
}

function mapOtlpStatus(rawStatus: unknown): string {
  if (!isRecord(rawStatus)) return "ok";
  const code = rawStatus.code;
  if (code === 2 || code === "STATUS_CODE_ERROR" || code === "ERROR") {
    return "error";
  }
  return "ok";
}

function mapSpanKind(rawKind: unknown): number {
  if (typeof rawKind === "number") return rawKind;
  if (rawKind === "SPAN_KIND_INTERNAL") return 1;
  if (rawKind === "SPAN_KIND_SERVER") return 2;
  if (rawKind === "SPAN_KIND_CLIENT") return 3;
  if (rawKind === "SPAN_KIND_PRODUCER") return 4;
  if (rawKind === "SPAN_KIND_CONSUMER") return 5;
  return 0;
}

export function parseOtlpJson(payload: unknown): ParsedOtlp {
  const spans: CapturedSpan[] = [];
  const failures: string[] = [];
  if (!isRecord(payload) || !Array.isArray(payload.resourceSpans)) {
    failures.push("Invalid OTLP JSON payload: missing resourceSpans array.");
    return { spans, failures, extractedText: JSON.stringify(payload ?? "") };
  }

  for (const resourceSpan of payload.resourceSpans) {
    if (!isRecord(resourceSpan)) continue;
    const resourceAttrs = isRecord(resourceSpan.resource)
      ? decodeAttributesJson(resourceSpan.resource.attributes)
      : {};
    const scopeSpansList = Array.isArray(resourceSpan.scopeSpans)
      ? resourceSpan.scopeSpans
      : [];

    for (const scopeSpan of scopeSpansList) {
      if (!isRecord(scopeSpan) || !Array.isArray(scopeSpan.spans)) continue;
      for (const rawSpan of scopeSpan.spans) {
        if (!isRecord(rawSpan)) continue;
        const traceId = normalizeIdHex(rawSpan.traceId, 16);
        const spanId = normalizeIdHex(rawSpan.spanId, 8);
        const parentSpanId = normalizeIdHex(rawSpan.parentSpanId, 8);
        const start = nanoToSeconds(rawSpan.startTimeUnixNano);
        const end = nanoToSeconds(rawSpan.endTimeUnixNano);
        if (!traceId || !spanId || start === undefined || end === undefined) {
          continue;
        }
        const spanAttrs = decodeAttributesJson(rawSpan.attributes);
        const data = { ...resourceAttrs, ...spanAttrs };
        const kind = mapSpanKind(rawSpan.kind);
        const links: SpanLink[] = [];
        if (Array.isArray(rawSpan.links)) {
          for (const rawLink of rawSpan.links) {
            if (!isRecord(rawLink)) continue;
            const lTraceId = normalizeIdHex(rawLink.traceId, 16);
            const lSpanId = normalizeIdHex(rawLink.spanId, 8);
            if (!lTraceId || !lSpanId) continue;
            links.push({
              trace_id: lTraceId,
              span_id: lSpanId,
              attributes: decodeAttributesJson(rawLink.attributes),
            });
          }
        }
        spans.push({
          span_id: spanId,
          trace_id: traceId,
          parent_span_id: parentSpanId,
          op: deriveOp(data, kind),
          description: typeof rawSpan.name === "string" ? rawSpan.name : undefined,
          start_timestamp: start,
          timestamp: end,
          data,
          status: mapOtlpStatus(rawSpan.status),
          ...(links.length > 0 ? { links } : {}),
          source: "otlp",
        });
      }
    }
  }

  return { spans, failures, extractedText: JSON.stringify(payload) };
}

// --- Minimal zero-dependency protobuf wire decoder for OTLP ExportTraceServiceRequest ---

class ProtoReader {
  private readonly buf: Buffer;
  private pos: number;
  private readonly end: number;

  constructor(buf: Buffer, start = 0, end = buf.length) {
    this.buf = buf;
    this.pos = start;
    this.end = end;
  }

  hasMore(): boolean {
    return this.pos < this.end;
  }

  readVarint(): bigint {
    let result = 0n;
    let shift = 0n;
    while (this.pos < this.end) {
      const byte = BigInt(this.buf[this.pos++]);
      result |= (byte & 0x7fn) << shift;
      if ((byte & 0x80n) === 0n) return result;
      shift += 7n;
    }
    throw new Error("Truncated varint in OTLP protobuf");
  }

  readTag(): { field: number; wireType: number } {
    const v = Number(this.readVarint());
    return { field: v >>> 3, wireType: v & 0x07 };
  }

  readBytes(): Buffer {
    const len = Number(this.readVarint());
    if (len < 0 || this.pos + len > this.end) {
      throw new Error("Truncated length-delimited field in OTLP protobuf");
    }
    const slice = this.buf.subarray(this.pos, this.pos + len);
    this.pos += len;
    return slice;
  }

  readFixed64(): bigint {
    if (this.pos + 8 > this.end) throw new Error("Truncated fixed64 in OTLP protobuf");
    const val = this.buf.readBigUInt64LE(this.pos);
    this.pos += 8;
    return val;
  }

  readDouble(): number {
    if (this.pos + 8 > this.end) throw new Error("Truncated double in OTLP protobuf");
    const val = this.buf.readDoubleLE(this.pos);
    this.pos += 8;
    return val;
  }

  readFixed32(): number {
    if (this.pos + 4 > this.end) throw new Error("Truncated fixed32 in OTLP protobuf");
    const val = this.buf.readUInt32LE(this.pos);
    this.pos += 4;
    return val;
  }

  skipField(wireType: number): void {
    switch (wireType) {
      case 0:
        this.readVarint();
        break;
      case 1:
        this.pos += 8;
        break;
      case 2:
        this.readBytes();
        break;
      case 5:
        this.pos += 4;
        break;
      default:
        throw new Error(`Unsupported protobuf wire type ${wireType}`);
    }
  }
}

function toSignedInt64(v: bigint): number {
  const signed = v >= 0x8000000000000000n ? v - 0x10000000000000000n : v;
  return Number(signed);
}

class ProtoBytes {
  readonly base64: string;
  readonly utf8: string;

  constructor(buf: Buffer) {
    this.base64 = buf.toString("base64");
    this.utf8 = buf.toString("utf8");
  }
}

function unwrapCapturedValue(value: unknown): unknown {
  if (value instanceof ProtoBytes) return value.base64;
  if (Array.isArray(value)) return value.map(unwrapCapturedValue);
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = unwrapCapturedValue(v);
    }
    return out;
  }
  return value;
}

function decodeAnyValueProto(bytes: Buffer): unknown {
  const reader = new ProtoReader(bytes);
  let value: unknown = undefined;
  while (reader.hasMore()) {
    const { field, wireType } = reader.readTag();
    switch (field) {
      case 1:
        value = reader.readBytes().toString("utf8");
        break;
      case 2:
        value = reader.readVarint() !== 0n;
        break;
      case 3:
        value = toSignedInt64(reader.readVarint());
        break;
      case 4:
        value = reader.readDouble();
        break;
      case 5: {
        const arrReader = new ProtoReader(reader.readBytes());
        const items: unknown[] = [];
        while (arrReader.hasMore()) {
          const inner = arrReader.readTag();
          if (inner.field === 1 && inner.wireType === 2) {
            items.push(decodeAnyValueProto(arrReader.readBytes()));
          } else {
            arrReader.skipField(inner.wireType);
          }
        }
        value = items;
        break;
      }
      case 6: {
        const kvReader = new ProtoReader(reader.readBytes());
        const obj: Record<string, unknown> = {};
        while (kvReader.hasMore()) {
          const inner = kvReader.readTag();
          if (inner.field === 1 && inner.wireType === 2) {
            const kv = decodeKeyValueProto(kvReader.readBytes());
            if (kv) obj[kv.key] = kv.value;
          } else {
            kvReader.skipField(inner.wireType);
          }
        }
        value = obj;
        break;
      }
      case 7:
        value = new ProtoBytes(reader.readBytes());
        break;
      default:
        reader.skipField(wireType);
    }
  }
  return value;
}

function decodeKeyValueProto(bytes: Buffer): { key: string; value: unknown } | undefined {
  const reader = new ProtoReader(bytes);
  let key = "";
  let value: unknown = undefined;
  while (reader.hasMore()) {
    const { field, wireType } = reader.readTag();
    if (field === 1 && wireType === 2) {
      key = reader.readBytes().toString("utf8");
    } else if (field === 2 && wireType === 2) {
      value = decodeAnyValueProto(reader.readBytes());
    } else {
      reader.skipField(wireType);
    }
  }
  return key ? { key, value } : undefined;
}

function decodeStatusProto(bytes: Buffer): { status: string; rawStatus: Record<string, unknown> } {
  const reader = new ProtoReader(bytes);
  let message: string | undefined;
  let code = 0;
  while (reader.hasMore()) {
    const { field, wireType } = reader.readTag();
    if (field === 2 && wireType === 2) {
      message = reader.readBytes().toString("utf8");
    } else if (field === 3 && wireType === 0) {
      code = Number(reader.readVarint());
    } else {
      reader.skipField(wireType);
    }
  }
  return {
    status: code === 2 ? "error" : "ok",
    rawStatus: {
      ...(message !== undefined ? { message } : {}),
      code,
    },
  };
}

function toOtlpAnyValueJson(value: unknown): Record<string, unknown> {
  if (value instanceof ProtoBytes) {
    return { bytesValue: value.base64, utf8Value: value.utf8 };
  }
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "boolean") return { boolValue: value };
  if (typeof value === "number") {
    return Number.isInteger(value) ? { intValue: value } : { doubleValue: value };
  }
  if (Array.isArray(value)) {
    return { arrayValue: { values: value.map(toOtlpAnyValueJson) } };
  }
  if (isRecord(value)) {
    return {
      kvlistValue: {
        values: Object.entries(value).map(([k, v]) => ({ key: k, value: toOtlpAnyValueJson(v) })),
      },
    };
  }
  return { stringValue: String(value ?? "") };
}

function toOtlpAttributesJson(attrs: Array<{ key: string; value: unknown }>): Array<Record<string, unknown>> {
  return attrs.map(({ key, value }) => ({ key, value: toOtlpAnyValueJson(value) }));
}

function decodeLinkProto(bytes: Buffer): { link: SpanLink; rawLink: Record<string, unknown> } | undefined {
  const reader = new ProtoReader(bytes);
  let traceId: string | undefined;
  let spanId: string | undefined;
  let traceState: string | undefined;
  const attributes: Record<string, unknown> = {};
  const rawLinkAttrs: Array<{ key: string; value: unknown }> = [];
  while (reader.hasMore()) {
    const { field, wireType } = reader.readTag();
    if (field === 1 && wireType === 2) {
      traceId = normalizeIdHex(reader.readBytes(), 16);
    } else if (field === 2 && wireType === 2) {
      spanId = normalizeIdHex(reader.readBytes(), 8);
    } else if (field === 3 && wireType === 2) {
      traceState = reader.readBytes().toString("utf8");
    } else if (field === 4 && wireType === 2) {
      const kv = decodeKeyValueProto(reader.readBytes());
      if (kv) {
        attributes[kv.key] = unwrapCapturedValue(kv.value);
        rawLinkAttrs.push(kv);
      }
    } else {
      reader.skipField(wireType);
    }
  }
  if (!traceId || !spanId) return undefined;
  return {
    link: {
      trace_id: traceId,
      span_id: spanId,
      ...(Object.keys(attributes).length > 0 ? { attributes } : {}),
    },
    rawLink: {
      traceId,
      spanId,
      ...(traceState !== undefined ? { traceState } : {}),
      ...(rawLinkAttrs.length > 0 ? { attributes: toOtlpAttributesJson(rawLinkAttrs) } : {}),
    },
  };
}

function decodeEventProto(bytes: Buffer): Record<string, unknown> {
  const reader = new ProtoReader(bytes);
  let name: string | undefined;
  const rawAttrs: Array<{ key: string; value: unknown }> = [];
  while (reader.hasMore()) {
    const { field, wireType } = reader.readTag();
    if (field === 2 && wireType === 2) {
      name = reader.readBytes().toString("utf8");
    } else if (field === 3 && wireType === 2) {
      const kv = decodeKeyValueProto(reader.readBytes());
      if (kv) rawAttrs.push(kv);
    } else {
      reader.skipField(wireType);
    }
  }
  return {
    ...(name !== undefined ? { name } : {}),
    ...(rawAttrs.length > 0 ? { attributes: toOtlpAttributesJson(rawAttrs) } : {}),
  };
}

function decodeSpanProto(
  bytes: Buffer,
  resourceAttrs: Record<string, unknown>,
): { span: CapturedSpan; rawSpan: Record<string, unknown> } | undefined {
  const reader = new ProtoReader(bytes);
  let traceId: string | undefined;
  let spanId: string | undefined;
  let traceState: string | undefined;
  let parentSpanId: string | undefined;
  let name: string | undefined;
  let kind = 0;
  let startNs: bigint | undefined;
  let endNs: bigint | undefined;
  let status = "ok";
  let rawStatus: Record<string, unknown> | undefined;
  const spanAttrs: Record<string, unknown> = {};
  const rawSpanAttrs: Array<{ key: string; value: unknown }> = [];
  const rawEvents: Array<Record<string, unknown>> = [];
  const links: SpanLink[] = [];
  const rawLinks: Array<Record<string, unknown>> = [];

  while (reader.hasMore()) {
    const { field, wireType } = reader.readTag();
    switch (field) {
      case 1:
        traceId = normalizeIdHex(reader.readBytes(), 16);
        break;
      case 2:
        spanId = normalizeIdHex(reader.readBytes(), 8);
        break;
      case 3:
        traceState = reader.readBytes().toString("utf8");
        break;
      case 4:
        parentSpanId = normalizeIdHex(reader.readBytes(), 8);
        break;
      case 5:
        name = reader.readBytes().toString("utf8");
        break;
      case 6:
        kind = Number(reader.readVarint());
        break;
      case 7:
        startNs = reader.readFixed64();
        break;
      case 8:
        endNs = reader.readFixed64();
        break;
      case 9: {
        const kv = decodeKeyValueProto(reader.readBytes());
        if (kv) {
          spanAttrs[kv.key] = unwrapCapturedValue(kv.value);
          rawSpanAttrs.push(kv);
        }
        break;
      }
      case 11:
        rawEvents.push(decodeEventProto(reader.readBytes()));
        break;
      case 13: {
        const decodedLink = decodeLinkProto(reader.readBytes());
        if (decodedLink) {
          links.push(decodedLink.link);
          rawLinks.push(decodedLink.rawLink);
        }
        break;
      }
      case 15: {
        const decodedStatus = decodeStatusProto(reader.readBytes());
        status = decodedStatus.status;
        rawStatus = decodedStatus.rawStatus;
        break;
      }
      default:
        reader.skipField(wireType);
    }
  }

  const start = startNs !== undefined ? nanoToSeconds(startNs) : undefined;
  const end = endNs !== undefined ? nanoToSeconds(endNs) : undefined;
  if (!traceId || !spanId || start === undefined || end === undefined) {
    return undefined;
  }

  const data = { ...resourceAttrs, ...spanAttrs };
  const rawSpan: Record<string, unknown> = {
    traceId,
    spanId,
    ...(traceState !== undefined ? { traceState } : {}),
    ...(parentSpanId ? { parentSpanId } : {}),
    ...(name !== undefined ? { name } : {}),
    attributes: toOtlpAttributesJson(rawSpanAttrs),
    ...(rawEvents.length > 0 ? { events: rawEvents } : {}),
    ...(rawLinks.length > 0 ? { links: rawLinks } : {}),
    ...(rawStatus !== undefined ? { status: rawStatus } : {}),
  };
  return {
    span: {
      span_id: spanId,
      trace_id: traceId,
      parent_span_id: parentSpanId,
      op: deriveOp(data, kind),
      description: name,
      start_timestamp: start,
      timestamp: end,
      data,
      status,
      ...(links.length > 0 ? { links } : {}),
      source: "otlp",
    },
    rawSpan,
  };
}

function decodeResourceProto(bytes: Buffer): {
  attrs: Record<string, unknown>;
  rawAttrs: Array<{ key: string; value: unknown }>;
} {
  const reader = new ProtoReader(bytes);
  const attrs: Record<string, unknown> = {};
  const rawAttrs: Array<{ key: string; value: unknown }> = [];
  while (reader.hasMore()) {
    const { field, wireType } = reader.readTag();
    if (field === 1 && wireType === 2) {
      const kv = decodeKeyValueProto(reader.readBytes());
      if (kv) {
        attrs[kv.key] = unwrapCapturedValue(kv.value);
        rawAttrs.push(kv);
      }
    } else {
      reader.skipField(wireType);
    }
  }
  return { attrs, rawAttrs };
}

function decodeScopeProto(bytes: Buffer): Record<string, unknown> {
  const reader = new ProtoReader(bytes);
  let name: string | undefined;
  let version: string | undefined;
  const rawAttrs: Array<{ key: string; value: unknown }> = [];
  while (reader.hasMore()) {
    const { field, wireType } = reader.readTag();
    if (field === 1 && wireType === 2) {
      name = reader.readBytes().toString("utf8");
    } else if (field === 2 && wireType === 2) {
      version = reader.readBytes().toString("utf8");
    } else if (field === 3 && wireType === 2) {
      const kv = decodeKeyValueProto(reader.readBytes());
      if (kv) rawAttrs.push(kv);
    } else {
      reader.skipField(wireType);
    }
  }
  return {
    ...(name !== undefined ? { name } : {}),
    ...(version !== undefined ? { version } : {}),
    ...(rawAttrs.length > 0 ? { attributes: toOtlpAttributesJson(rawAttrs) } : {}),
  };
}

function decodeScopeSpansProto(
  bytes: Buffer,
  resourceAttrs: Record<string, unknown>,
): { spans: CapturedSpan[]; rawScopeSpan: Record<string, unknown> } {
  const reader = new ProtoReader(bytes);
  const spans: CapturedSpan[] = [];
  const rawSpans: Array<Record<string, unknown>> = [];
  let rawScope: Record<string, unknown> | undefined;
  while (reader.hasMore()) {
    const { field, wireType } = reader.readTag();
    if (field === 1 && wireType === 2) {
      rawScope = decodeScopeProto(reader.readBytes());
    } else if (field === 2 && wireType === 2) {
      const decoded = decodeSpanProto(reader.readBytes(), resourceAttrs);
      if (decoded) {
        spans.push(decoded.span);
        rawSpans.push(decoded.rawSpan);
      }
    } else {
      reader.skipField(wireType);
    }
  }
  return {
    spans,
    rawScopeSpan: {
      ...(rawScope ? { scope: rawScope } : {}),
      spans: rawSpans,
    },
  };
}

function decodeResourceSpansProto(bytes: Buffer): {
  spans: CapturedSpan[];
  rawResourceSpan: Record<string, unknown>;
} {
  const reader = new ProtoReader(bytes);
  let resourceAttrs: Record<string, unknown> = {};
  let rawResourceAttrs: Array<{ key: string; value: unknown }> = [];
  const scopeBuckets: Buffer[] = [];

  while (reader.hasMore()) {
    const { field, wireType } = reader.readTag();
    if (field === 1 && wireType === 2) {
      const decoded = decodeResourceProto(reader.readBytes());
      resourceAttrs = decoded.attrs;
      rawResourceAttrs = decoded.rawAttrs;
    } else if (field === 2 && wireType === 2) {
      scopeBuckets.push(reader.readBytes());
    } else {
      reader.skipField(wireType);
    }
  }

  const spans: CapturedSpan[] = [];
  const rawScopeSpans: Array<Record<string, unknown>> = [];
  for (const bucket of scopeBuckets) {
    const decoded = decodeScopeSpansProto(bucket, resourceAttrs);
    spans.push(...decoded.spans);
    rawScopeSpans.push(decoded.rawScopeSpan);
  }
  return {
    spans,
    rawResourceSpan: {
      resource: { attributes: toOtlpAttributesJson(rawResourceAttrs) },
      scopeSpans: rawScopeSpans,
    },
  };
}

export function parseOtlpProtobuf(buf: Buffer): ParsedOtlp {
  try {
    const reader = new ProtoReader(buf);
    const spans: CapturedSpan[] = [];
    const rawResourceSpans: Array<Record<string, unknown>> = [];
    while (reader.hasMore()) {
      const { field, wireType } = reader.readTag();
      if (field === 1 && wireType === 2) {
        const decoded = decodeResourceSpansProto(reader.readBytes());
        spans.push(...decoded.spans);
        rawResourceSpans.push(decoded.rawResourceSpan);
      } else {
        reader.skipField(wireType);
      }
    }
    return {
      spans,
      failures: [],
      extractedText: JSON.stringify({ resourceSpans: rawResourceSpans }),
    };
  } catch (error) {
    return {
      spans: [],
      failures: [
        `Failed to parse OTLP protobuf: ${error instanceof Error ? error.message : String(error)}`,
      ],
      extractedText: buf.toString("utf8"),
    };
  }
}

export function parseOtlpPayload(buf: Buffer, contentType?: string): ParsedOtlp {
  const ct = (contentType ?? "").toLowerCase();
  if (ct.includes("application/x-protobuf") || ct.includes("application/protobuf")) {
    return parseOtlpProtobuf(buf);
  }
  if (ct.includes("application/json")) {
    try {
      return parseOtlpJson(JSON.parse(buf.toString("utf8")));
    } catch (error) {
      return {
        spans: [],
        failures: [
          `Invalid OTLP JSON: ${error instanceof Error ? error.message : String(error)}`,
        ],
        extractedText: buf.toString("utf8"),
      };
    }
  }
  // Auto-detect JSON vs protobuf if Content-Type is missing.
  const firstByte = buf.find((b) => b !== 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d);
  if (firstByte === 0x7b /* '{' */) {
    try {
      return parseOtlpJson(JSON.parse(buf.toString("utf8")));
    } catch {
      // fall through to protobuf
    }
  }
  return parseOtlpProtobuf(buf);
}
