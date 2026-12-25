import type { CapturedSpan } from "../receiver/types.ts";
import { isOpenRouterCall } from "./request-rules.ts";
import { isAiSpan, isErrorStatus, isModelCallSpan } from "./tree.ts";
import type { CheckResult, EvaluationContext } from "./types.ts";

export const CONTENT_ATTRIBUTES = [
  "gen_ai.input.messages",
  "gen_ai.output.messages",
  "gen_ai.system_instructions",
  "gen_ai.tool.call.arguments",
  "gen_ai.tool.call.result",
  // Old names that SDKs still write for the same content. Sentry stores them under the new name.
  "gen_ai.request.messages",
  "gen_ai.response.text",
  "gen_ai.tool.input",
  "gen_ai.tool.output",
] as const;

export const CONTENT_ATTRIBUTE_STORED_AS: Record<string, string> = {
  "gen_ai.request.messages": "gen_ai.input.messages",
  "gen_ai.response.text": "gen_ai.output.messages",
  "gen_ai.tool.input": "gen_ai.tool.call.arguments",
  "gen_ai.tool.output": "gen_ai.tool.call.result",
};

// An empty container ("{}", "[]") or "null" carries no content: SDKs write it when a value was stripped.
function isEmptyContentValue(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed === "" || trimmed === "{}" || trimmed === "[]" || trimmed === "null" || trimmed === '""';
  }
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === "object") return Object.keys(value).length === 0;
  return false;
}

function hasMatchingAttrs(
  span: CapturedSpan,
  predicate: (key: string) => boolean,
): string[] {
  const hits: string[] = [];
  for (const key of Object.keys(span.data)) {
    if (predicate(key) && !isEmptyContentValue(span.data[key])) {
      hits.push(key);
    }
  }
  return hits;
}

function hasAnyContentAttribute(span: CapturedSpan): string[] {
  return hasMatchingAttrs(
    span,
    (key) =>
      (CONTENT_ATTRIBUTES as readonly string[]).includes(key) ||
      key.startsWith("mcp.request.argument."),
  );
}

function hasMcpSecretArguments(span: CapturedSpan): string[] {
  return hasMatchingAttrs(
    span,
    (key) => key === "gen_ai.tool.call.arguments" || key === "gen_ai.tool.input" || key.startsWith("mcp.request.argument."),
  );
}

function hasToolResultAttribute(span: CapturedSpan): string[] {
  return hasMatchingAttrs(
    span,
    (key) => key === "gen_ai.tool.call.result" || key === "gen_ai.tool.output" || key === "gen_ai.memory.records",
  );
}

const TOOL_RESULT_PART_TYPES = new Set([
  "tool-result",
  "tool_result",
  "tool_call_response",
  "tool-call-response",
  "function_response",
  "function-response",
]);

function isRedactedPlaceholder(val: unknown): boolean {
  if (val === undefined || val === null) return true;
  if (typeof val === "string") {
    const trimmed = val.trim();
    return trimmed === "" || /^\[(?:redacted|filtered|removed)\]$/i.test(trimmed);
  }
  if (Array.isArray(val)) return val.every(isRedactedPlaceholder);
  if (typeof val === "object") {
    const rec = val as Record<string, unknown>;
    const keys = Object.keys(rec);
    if (keys.length === 0) return true;
    if ("value" in rec && keys.every((k) => k === "value" || k === "type")) {
      return isRedactedPlaceholder(rec.value);
    }
    return false;
  }
  return false;
}

function isPartPayloadRedacted(partRec: Record<string, unknown>, checkText: boolean): boolean {
  const keys = checkText
    ? ["response", "result", "output", "content", "text"]
    : ["response", "result", "output", "content"];
  for (const key of keys) {
    if (key in partRec && !isRedactedPlaceholder(partRec[key])) {
      return false;
    }
  }
  return true;
}

function areMessagePartsRedacted(items: unknown[]): boolean {
  for (const item of items) {
    if (item && typeof item === "object" && !Array.isArray(item)) {
      if (!isPartPayloadRedacted(item as Record<string, unknown>, true)) {
        return false;
      }
    } else if (!isRedactedPlaceholder(item)) {
      return false;
    }
  }
  return true;
}

function hasUnredactedToolResponsePart(items: unknown[]): boolean {
  for (const item of items) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const partRec = item as Record<string, unknown>;
    if (TOOL_RESULT_PART_TYPES.has(String(partRec.type ?? ""))) {
      if (!isPartPayloadRedacted(partRec, true)) {
        return true;
      }
    }
  }
  return false;
}

// The current name, and the old one that SDKs still write for the same content.
const INPUT_MESSAGE_ATTRIBUTES = ["gen_ai.input.messages", "gen_ai.request.messages"];

function hasUnredactedInputToolResultMessage(span: CapturedSpan): string[] {
  if (!isAiSpan(span)) return [];
  return INPUT_MESSAGE_ATTRIBUTES.flatMap((name) => unredactedToolResultIn(name, span.data[name]));
}

function unredactedToolResultIn(name: string, raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];
  for (const msg of parsed) {
    if (!msg || typeof msg !== "object" || Array.isArray(msg)) continue;
    const rec = msg as Record<string, unknown>;
    if (Array.isArray(rec.parts) && hasUnredactedToolResponsePart(rec.parts)) {
      return [`${name}(tool-result)`];
    }
    if (Array.isArray(rec.content) && hasUnredactedToolResponsePart(rec.content)) {
      return [`${name}(tool-result)`];
    }
    if (rec.role === "tool" || rec.role === "toolResult") {
      if (Array.isArray(rec.parts) && !areMessagePartsRedacted(rec.parts)) {
        return [`${name}(tool-result)`];
      }
      if (Array.isArray(rec.content) && !areMessagePartsRedacted(rec.content)) {
        return [`${name}(tool-result)`];
      }
      const nonArrayRec: Record<string, unknown> = Array.isArray(rec.content)
        ? { ...rec, content: undefined }
        : rec;
      if (!isPartPayloadRedacted(nonArrayRec, false)) {
        return [`${name}(tool-result)`];
      }
    }
  }
  return [];
}

function parseMessageArray(raw: unknown): Array<Record<string, unknown>> {
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(
    (item): item is Record<string, unknown> =>
      Boolean(item) && typeof item === "object" && !Array.isArray(item),
  );
}

function messagePartsContainUnredactedText(items: unknown[]): boolean {
  for (const item of items) {
    if (typeof item === "string") {
      if (!isRedactedPlaceholder(item)) return true;
      continue;
    }
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const part = item as Record<string, unknown>;
    if (TOOL_RESULT_PART_TYPES.has(String(part.type ?? ""))) continue;
    if (part.type === undefined || part.type === "text" || part.type === "output_text" || part.type === "input_text") {
      const candidate = part.text ?? part.content;
      if (typeof candidate === "string" && !isRedactedPlaceholder(candidate)) return true;
    }
  }
  return false;
}

function messageHasRetainedText(msg: Record<string, unknown>): boolean {
  if (typeof msg.content === "string" && !isRedactedPlaceholder(msg.content)) return true;
  if (typeof msg.text === "string" && !isRedactedPlaceholder(msg.text)) return true;
  if (Array.isArray(msg.content) && messagePartsContainUnredactedText(msg.content)) return true;
  if (Array.isArray(msg.parts) && messagePartsContainUnredactedText(msg.parts)) return true;
  return false;
}

function hasRetainedUserQuestion(spans: CapturedSpan[]): boolean {
  return spans.some((s) =>
    INPUT_MESSAGE_ATTRIBUTES.some((name) =>
      parseMessageArray(s.data[name]).some((msg) => msg.role === "user" && messageHasRetainedText(msg)),
    ),
  );
}

function hasRetainedAssistantAnswer(spans: CapturedSpan[]): boolean {
  return spans.some((s) =>
    parseMessageArray(s.data["gen_ai.output.messages"]).some(
      (msg) => (msg.role === undefined || msg.role === "assistant") && messageHasRetainedText(msg),
    ),
  );
}

function hasRetrievedRecordLeak(span: CapturedSpan): string[] {
  return [...hasToolResultAttribute(span), ...hasUnredactedInputToolResultMessage(span)];
}

function stripAiSpanContentFromObj(attrs: Record<string, unknown>, opHint?: string): void {
  const isAi =
    attrs["gen_ai.operation.name"] !== undefined ||
    (typeof opHint === "string" && opHint.startsWith("gen_ai.")) ||
    (typeof attrs["sentry.op"] === "string" && String(attrs["sentry.op"]).startsWith("gen_ai.")) ||
    (typeof attrs["sentry.op"] === "object" &&
      attrs["sentry.op"] !== null &&
      typeof (attrs["sentry.op"] as Record<string, unknown>).value === "string" &&
      String((attrs["sentry.op"] as Record<string, unknown>).value).startsWith("gen_ai."));
  if (!isAi) return;
  for (const key of CONTENT_ATTRIBUTES) {
    delete attrs[key];
  }
}

export function stripExemptAiContentFromRawPayload(rawText: string): string {
  const trimmed = rawText.trim();
  if (!trimmed) return rawText;

  // OTLP JSON payload
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      if (Array.isArray(parsed.resourceSpans)) {
        for (const rs of parsed.resourceSpans) {
          if (!rs || typeof rs !== "object") continue;
          const scopeSpans = (rs as Record<string, unknown>).scopeSpans;
          if (!Array.isArray(scopeSpans)) continue;
          for (const ss of scopeSpans) {
            if (!ss || typeof ss !== "object") continue;
            const spans = (ss as Record<string, unknown>).spans;
            if (!Array.isArray(spans)) continue;
            for (const sp of spans) {
              if (!sp || typeof sp !== "object" || !Array.isArray((sp as Record<string, unknown>).attributes)) continue;
              const attrs = (sp as Record<string, unknown>).attributes as Array<{ key?: string; value?: { stringValue?: string } }>;
              const isAi = attrs.some(
                (a) =>
                  a.key === "gen_ai.operation.name" ||
                  (a.key === "sentry.op" && String(a.value?.stringValue ?? "").startsWith("gen_ai.")),
              );
              if (isAi) {
                (sp as Record<string, unknown>).attributes = attrs.filter(
                  (a) => !(CONTENT_ATTRIBUTES as readonly string[]).includes(String(a.key ?? "")),
                );
              }
            }
          }
        }
        return JSON.stringify(parsed);
      }
    } catch {
      // fall through to envelope parser
    }
  }

  // Sentry envelope (supports newline-delimited and length-prefixed items)
  const buf = Buffer.from(rawText, "utf8");
  const readLine = (offset: number): { line: string; nextOffset: number } | undefined => {
    if (offset >= buf.length) return undefined;
    const nl = buf.indexOf(0x0a, offset);
    if (nl === -1) return { line: buf.subarray(offset).toString("utf8").replace(/\r$/, ""), nextOffset: buf.length };
    return { line: buf.subarray(offset, nl).toString("utf8").replace(/\r$/, ""), nextOffset: nl + 1 };
  };
  let offset = 0;
  const envHeader = readLine(offset);
  if (!envHeader) return rawText;
  offset = envHeader.nextOffset;
  const parts: string[] = [envHeader.line];

  while (offset < buf.length) {
    while (offset < buf.length && (buf[offset] === 0x0a || buf[offset] === 0x0d)) offset++;
    if (offset >= buf.length) break;
    const itemHdrLine = readLine(offset);
    if (!itemHdrLine) break;
    offset = itemHdrLine.nextOffset;
    let itemHdr: Record<string, unknown> | undefined;
    try {
      itemHdr = JSON.parse(itemHdrLine.line) as Record<string, unknown>;
    } catch {
      return rawText;
    }
    let bodyText: string;
    const len = typeof itemHdr.length === "number" ? itemHdr.length : undefined;
    if (len !== undefined && Number.isInteger(len) && len >= 0 && offset + len <= buf.length) {
      bodyText = buf.subarray(offset, offset + len).toString("utf8");
      offset += len;
      if (offset < buf.length && buf[offset] === 0x0d) offset++;
      if (offset < buf.length && buf[offset] === 0x0a) offset++;
    } else {
      const bodyLine = readLine(offset);
      if (!bodyLine) break;
      bodyText = bodyLine.line;
      offset = bodyLine.nextOffset;
    }

    let rewrittenBody = bodyText;
    const itemType = itemHdr.type;
    if (itemType === "span" || itemType === "transaction") {
      try {
        const body = JSON.parse(bodyText) as Record<string, unknown>;
        if (itemType === "span" && Array.isArray(body.items)) {
          for (const item of body.items) {
            if (item && typeof item === "object" && typeof (item as Record<string, unknown>).attributes === "object") {
              stripAiSpanContentFromObj((item as Record<string, unknown>).attributes as Record<string, unknown>);
            }
          }
          rewrittenBody = JSON.stringify(body);
        } else {
          if (body.data && typeof body.data === "object" && !Array.isArray(body.data)) {
            stripAiSpanContentFromObj(
              body.data as Record<string, unknown>,
              String(body.op ?? ""),
            );
          }
          if (Array.isArray(body.spans)) {
            for (const sp of body.spans) {
              if (sp && typeof sp === "object" && typeof (sp as Record<string, unknown>).data === "object") {
                const spRec = sp as Record<string, unknown>;
                stripAiSpanContentFromObj(spRec.data as Record<string, unknown>, String(spRec.op ?? ""));
              }
            }
          }
          const contexts = body.contexts as Record<string, unknown> | undefined;
          const trace = contexts?.trace as Record<string, unknown> | undefined;
          if (trace && typeof trace.data === "object" && trace.data !== null) {
            stripAiSpanContentFromObj(trace.data as Record<string, unknown>, String(trace.op ?? body.op ?? ""));
          }
          rewrittenBody = JSON.stringify(body);
        }
      } catch {
        // leave unparseable item unchanged
      }
    }

    parts.push(itemHdrLine.line, rewrittenBody);
  }
  return parts.join("\n");
}

function valueContainsSeeded(value: unknown, seeded: string): boolean {
  if (value === undefined || value === null) return false;
  const serialized = typeof value === "string" ? value : JSON.stringify(value);
  return rawContainsSeededValue([serialized], seeded);
}

function nonContentSpanDataContainsSeeded(span: CapturedSpan, seeded: string): boolean {
  const isAi = isAiSpan(span);
  for (const [key, val] of Object.entries(span.data)) {
    if (isAi && (CONTENT_ATTRIBUTES as readonly string[]).includes(key)) {
      continue;
    }
    if (valueContainsSeeded(val, seeded)) return true;
  }
  if (valueContainsSeeded(span.description, seeded)) return true;
  if (valueContainsSeeded(span.tags, seeded)) return true;
  if (valueContainsSeeded(span.user, seeded)) return true;
  return false;
}

function nonExemptFieldsContainSeeded(ctx: EvaluationContext, seeded: string): boolean {
  for (const span of ctx.tree.spans) {
    if (nonContentSpanDataContainsSeeded(span, seeded)) return true;
  }
  for (const event of ctx.capture.events) {
    if (
      valueContainsSeeded(event.message, seeded) ||
      valueContainsSeeded(event.exception_values, seeded) ||
      valueContainsSeeded(event.tags, seeded) ||
      valueContainsSeeded(event.user, seeded) ||
      valueContainsSeeded(event.breadcrumbs, seeded) ||
      valueContainsSeeded(event.extra, seeded)
    ) {
      return true;
    }
  }
  for (const log of ctx.capture.logs) {
    if (valueContainsSeeded(log.body, seeded) || valueContainsSeeded(log.attributes, seeded)) {
      return true;
    }
  }
  return false;
}

function aiContentAttributesContainSeeded(ctx: EvaluationContext, seeded: string): boolean {
  for (const span of ctx.tree.spans) {
    if (!isAiSpan(span)) continue;
    for (const key of CONTENT_ATTRIBUTES) {
      if (valueContainsSeeded(span.data[key], seeded)) return true;
    }
  }
  return false;
}

export function rawContainsSeededValue(rawTexts: string[], seeded: string): boolean {
  // Python's json.dumps writes non-ASCII as \uXXXX, and an AI attribute is JSON inside the JSON envelope.
  const asciiEscaped = JSON.stringify(seeded)
    .slice(1, -1)
    .replace(/[\u0080-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
  const variants = [
    seeded,
    encodeURIComponent(seeded),
    JSON.stringify(seeded).slice(1, -1),
    asciiEscaped,
    JSON.stringify(asciiEscaped).slice(1, -1),
  ];
  for (const text of rawTexts) {
    for (const v of variants) {
      if (v && text.includes(v)) return true;
    }
  }
  return false;
}

function makePrivacyResult(
  id: string,
  level: "required" | "pending" | "advice",
  status: CheckResult["status"],
  detail: string,
  spanIds: string[] = [],
): CheckResult {
  return {
    id,
    level,
    status,
    expectedFailure: false,
    detail,
    spanIds: [...new Set(spanIds)],
  };
}

export function isOptedOutDropScenario(ctx: EvaluationContext): boolean {
  return ctx.manifest.privacy.some(
    (p) => p.pattern === "drop-opted-out" && p.off === ctx.scenarioName,
  );
}

export function evaluatePrivacyChecks(ctx: EvaluationContext): CheckResult[] {
  if (ctx.manifest.privacy.length === 0) return [];
  const results: CheckResult[] = [];
  const aiSpans = ctx.tree.spans.filter(isAiSpan);
  const modelSpans = ctx.tree.spans.filter(isModelCallSpan);

  for (const spec of ctx.manifest.privacy) {
    // Pattern 6: drop opted-out users + pseudonymous user ids
    if (spec.pattern === "drop-opted-out") {
      if (spec.off === ctx.scenarioName) {
        // Errors and logs count too: an opted-out user's error report carries their data as much as a span does.
        const { spans, events, logs } = ctx.capture;
        const sent = spans.length + events.length + logs.length;
        results.push(
          sent === 0
            ? makePrivacyResult(
                "opted-out-sends-nothing",
                "required",
                "pass",
                "Opted-out run sent 0 spans, error events and logs.",
              )
            : makePrivacyResult(
                "opted-out-sends-nothing",
                "required",
                "fail",
                `Opted-out run still sent ${spans.length} span(s), ${events.length} error event(s) and ${logs.length} log(s).`,
                spans.map((s) => s.span_id),
              ),
        );
      }
      if (spec.on === ctx.scenarioName) {
        results.push(
          ctx.tree.spans.length > 0
            ? makePrivacyResult(
                "opted-in-sends",
                "required",
                "pass",
                `Opted-in run sent ${ctx.tree.spans.length} span(s).`,
                ctx.tree.spans.map((s) => s.span_id),
              )
            : makePrivacyResult(
                "opted-in-sends",
                "required",
                "fail",
                "Opted-in run sent 0 spans.",
              ),
        );
        const userIdOf = (s: CapturedSpan) => s.data["user.id"] ?? s.user?.id;
        const isHash = (id: unknown) => typeof id === "string" && /^[0-9a-f]{64}$/i.test(id);
        // Every AI span needs a hashed id. Other spans may have none, but never a raw one.
        const badIdSpans = ctx.tree.spans.filter((s) =>
          isAiSpan(s) ? !isHash(userIdOf(s)) : userIdOf(s) !== undefined && !isHash(userIdOf(s)),
        );
        const allSha256 = aiSpans.length > 0 && badIdSpans.length === 0;
        results.push(
          allSha256
            ? makePrivacyResult(
                "user-id-pseudonymous",
                "required",
                "pass",
                "user.id is a 64-char hex digest on every AI span.",
              )
            : makePrivacyResult(
                "user-id-pseudonymous",
                "required",
                "fail",
                `Expected a 64-char hex user.id on every AI span, got [${badIdSpans.map((s) => `${s.op}: ${userIdOf(s) ?? "none"}`).join(", ")}]`,
                badIdSpans.map((s) => s.span_id),
              ),
        );
      }
    }

    // Content-off / Content-on checks for patterns 1, 2, 3, 5, 7
    if (spec.pattern !== "drop-opted-out" && spec.pattern !== "pii-redaction") {
      const isMcpArgsPattern = spec.pattern === "secrets-in-mcp-arguments";
      const isRetrievedPattern = spec.pattern === "redact-retrieved-records";
      const attrFinder = isMcpArgsPattern
        ? hasMcpSecretArguments
        : isRetrievedPattern
          ? hasRetrievedRecordLeak
          : hasAnyContentAttribute;
      const candidateSpans = isMcpArgsPattern || isRetrievedPattern ? ctx.tree.spans : aiSpans;
      const mcpSpans = ctx.tree.spans.filter((s) => s.op.startsWith("mcp."));

      // MCP arguments stay private even in the run that proves results are visible.
      if (spec.off === ctx.scenarioName || isMcpArgsPattern) {
        const hasRequiredSpans = isMcpArgsPattern
          ? aiSpans.length > 0 || mcpSpans.length > 0
          : aiSpans.length > 0 && modelSpans.length > 0;

        if (!hasRequiredSpans) {
          results.push(
            makePrivacyResult(
              "content-off-keeps-spans",
              "required",
              "fail",
              `Expected traced spans in "${ctx.scenarioName}" even with redacted content.`,
            ),
          );
        } else {
          const spansWithForbiddenContent = candidateSpans.filter((s) => attrFinder(s).length > 0);
          const missingMetadata = modelSpans.filter(
            (s) =>
              !s.data["gen_ai.operation.name"] ||
              !s.data["gen_ai.request.model"] ||
              (!isErrorStatus(s) && typeof s.data["gen_ai.usage.input_tokens"] !== "number"),
          );

          // For pattern 2 (per-customer-opt-out), verify provider.zdr: true was sent to OpenRouter.
          let zdrMissing = false;
          if (spec.pattern === "per-customer-opt-out") {
            const openRouterCalls = ctx.recordedCalls.filter(
              (c) => c.method === "POST" && isOpenRouterCall(c, ctx.manifest.upstreams),
            );
            if (openRouterCalls.length > 0) {
              zdrMissing = openRouterCalls.some((c) => {
                const provider = c.jsonBody?.provider as Record<string, unknown> | undefined;
                return provider?.zdr !== true;
              });
            }
          }

          const missingRetainedTranscript =
            isRetrievedPattern &&
            (!hasRetainedUserQuestion(candidateSpans) || !hasRetainedAssistantAnswer(candidateSpans));

          if (spansWithForbiddenContent.length > 0) {
            const keys = spansWithForbiddenContent.flatMap(attrFinder);
            results.push(
              makePrivacyResult(
                "content-off-keeps-spans",
                "required",
                "fail",
                `Forbidden content attributes still recorded in "${ctx.scenarioName}": ${[...new Set(keys)].join(", ")}`,
                spansWithForbiddenContent.map((s) => s.span_id),
              ),
            );
          } else if (missingRetainedTranscript) {
            results.push(
              makePrivacyResult(
                "content-off-keeps-spans",
                "required",
                "fail",
                `Pattern "redact-retrieved-records" requires retaining both user question and assistant answer in "${ctx.scenarioName}".`,
                candidateSpans.map((s) => s.span_id),
              ),
            );
          } else if (missingMetadata.length > 0) {
            results.push(
              makePrivacyResult(
                "content-off-keeps-spans",
                "required",
                "fail",
                `AI spans missing operation, model, or tokens in "${ctx.scenarioName}".`,
                missingMetadata.map((s) => s.span_id),
              ),
            );
          } else if (zdrMissing) {
            results.push(
              makePrivacyResult(
                "content-off-keeps-spans",
                "required",
                "fail",
                `OpenRouter request in "${ctx.scenarioName}" did not send provider: { zdr: true }.`,
              ),
            );
          } else {
            results.push(
              makePrivacyResult(
                "content-off-keeps-spans",
                "required",
                "pass",
                `Kept ${candidateSpans.length} span(s) with metadata/tokens and 0 forbidden content attributes${spec.pattern === "per-customer-opt-out" ? " (+ provider.zdr: true)" : ""}.`,
                candidateSpans.map((s) => s.span_id),
              ),
            );
          }
        }
      }

      if (spec.on === ctx.scenarioName) {
        const spansWithContent = candidateSpans.filter((s) => isMcpArgsPattern
          ? (!isEmptyContentValue(s.data["gen_ai.tool.name"]) || !isEmptyContentValue(s.data["mcp.tool.name"])) &&
            (!isEmptyContentValue(s.data["gen_ai.tool.call.result"]) || !isEmptyContentValue(s.data["mcp.tool.result.content"]))
          : attrFinder(s).length > 0);
        results.push(
          spansWithContent.length > 0
            ? makePrivacyResult(
                "content-on-elsewhere",
                "required",
                "pass",
                `${spansWithContent.length} span(s) in "${ctx.scenarioName}" carry content attributes.`,
                spansWithContent.map((s) => s.span_id),
              )
            : makePrivacyResult(
                "content-on-elsewhere",
                "required",
                "fail",
                `No span in "${ctx.scenarioName}" carried expected content attributes.`,
                candidateSpans.map((s) => s.span_id),
              ),
        );
      }
    }

    const shouldCheckSeeded =
      Array.isArray(spec.seeded) &&
      spec.seeded.length > 0 &&
      (spec.off === ctx.scenarioName ||
        spec.pattern === "secrets-in-mcp-arguments" ||
        spec.pattern === "pii-redaction" ||
        (spec.pattern === "drop-opted-out" && spec.on === ctx.scenarioName));

    if (shouldCheckSeeded && spec.seeded) {
      if (spec.pattern === "pii-redaction" && ctx.scenarioName === spec.on) {
        const strippedRawTexts = ctx.capture.rawTexts.map(stripExemptAiContentFromRawPayload);
        const leakedOutsideRaw = spec.seeded.filter((val) => rawContainsSeededValue(strippedRawTexts, val));
        const leakedOutsideNormalized = spec.seeded.filter((val) => nonExemptFieldsContainSeeded(ctx, val));
        const leakedOutside = [...new Set([...leakedOutsideRaw, ...leakedOutsideNormalized])];
        const missingFromProbeContent = spec.seeded.filter(
          (val) => !aiContentAttributesContainSeeded(ctx, val),
        );
        results.push(
          leakedOutside.length === 0 && missingFromProbeContent.length === 0
            ? makePrivacyResult(
                "seeded-values-absent",
                "required",
                "pass",
                `All ${spec.seeded.length} probe value(s) appeared only in AI span content attributes (not in raw event payloads, logs, breadcrumbs, or non-AI attrs).`,
              )
            : makePrivacyResult(
                "seeded-values-absent",
                "required",
                "fail",
                leakedOutside.length > 0
                  ? `Seeded value(s) leaked outside AI span content attributes in scrub-probe: ${leakedOutside.join(", ")}`
                  : `scrub-probe did not emit seeded probe value(s) in AI span content attributes: ${missingFromProbeContent.join(", ")}`,
              ),
        );
      } else {
        const leaked = spec.seeded.filter((val) => rawContainsSeededValue(ctx.capture.rawTexts, val));
        results.push(
          leaked.length === 0
            ? makePrivacyResult(
                "seeded-values-absent",
                "required",
                "pass",
                `None of ${spec.seeded.length} seeded value(s) appeared in raw capture bytes.`,
              )
            : makePrivacyResult(
                "seeded-values-absent",
                "required",
                "fail",
                `Seeded value(s) leaked in raw capture bytes: ${leaked.join(", ")}`,
              ),
        );
      }
    }

    if (spec.pattern === "pii-redaction" && ctx.scenarioName === spec.on) {
      if (ctx.mode !== "live") {
        results.push(
          makePrivacyResult(
            "server-scrubbing",
            "advice",
            "skipped",
            "Server-side scrubbing check requires --mode live.",
          ),
        );
      } else if (ctx.serverScrubReadback?.checked) {
        results.push(
          makePrivacyResult(
            "server-scrubbing",
            "required",
            ctx.serverScrubReadback.masked ? "pass" : "fail",
            ctx.serverScrubReadback.detail,
          ),
        );
      } else {
        results.push(
          makePrivacyResult(
            "server-scrubbing",
            "required",
            "inconclusive",
            ctx.serverScrubReadback?.detail ?? "Server-side scrubbing requires Sentry API read-back verification.",
          ),
        );
      }
    }
  }

  return results;
}
