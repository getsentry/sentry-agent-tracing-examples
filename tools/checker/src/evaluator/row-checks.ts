import { normalizeCheckLevel, type ContractCheckDef } from "../contracts/schema.ts";
import type { CapturedSpan, RecordedHttpCall } from "../receiver/types.ts";
import { isModelInferenceCall } from "./request-rules.ts";
import {
  findAncestors,
  getOperationName,
  getTopAgentSpans,
  isAgentSpan,
  isAiSpan,
  isDbSpan,
  isDecideSpan,
  isEmbeddingsSpan,
  isErrorStatus,
  isHttpClientSpan,
  isModelCallSpan,
  isToolSpan,
  spanKey,
  isProviderErrorScenario,
} from "./tree.ts";
import type { CheckOutcomeStatus, CheckResult, EvaluationContext } from "./types.ts";

function makeResult(
  def: ContractCheckDef,
  status: CheckOutcomeStatus,
  detail: string,
  spanIds: string[] = [],
): CheckResult {
  return {
    id: def.id,
    level: normalizeCheckLevel(def.level),
    status,
    expectedFailure: false,
    detail,
    spanIds: [...new Set(spanIds)],
  };
}

function asNonEmptyString(val: unknown): string | undefined {
  return typeof val === "string" && val.trim() !== "" ? val : undefined;
}

const NON_MODEL_UPSTREAMS = new Set(["github", "slack", "sentry"]);
const MODEL_API_PATH_REGEX =
  /(?:^|\/)(?:chat\/completions|completions|responses|messages|embeddings|decisions|systemone|ai\/language-model|ai\/embedding-model|api\/v1\/(?:chat\/completions|responses|messages|embeddings))\/?(?:$|\?)|\/_ai|:(?:generateContent|streamGenerateContent)/;

interface UpstreamInfo {
  remoteHosts: Set<string>;
  modelOrigins: Set<string>;
  nonModelOrigins: Set<string>;
}

function getUpstreamInfo(ctx: EvaluationContext): UpstreamInfo {
  const remoteHosts = new Set<string>([
    "openrouter.ai",
    "api.openai.com",
    "api.anthropic.com",
    "generativelanguage.googleapis.com",
    "ai-gateway.vercel.sh",
  ]);
  const modelOrigins = new Set<string>();
  const nonModelOrigins = new Set<string>();

  for (const [name, upstream] of Object.entries(ctx.manifest.upstreams)) {
    if (NON_MODEL_UPSTREAMS.has(name)) continue;
    try {
      const parsed = new URL(upstream.url);
      if (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") {
        remoteHosts.add(parsed.hostname);
      } else {
        modelOrigins.add(parsed.host);
      }
    } catch {
      // ignore invalid url
    }
  }
  for (const call of ctx.recordedCalls) {
    try {
      const parsed = new URL(call.targetUrl);
      if (NON_MODEL_UPSTREAMS.has(call.upstream)) {
        nonModelOrigins.add(parsed.host);
      } else {
        modelOrigins.add(parsed.host);
        if (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") {
          remoteHosts.add(parsed.hostname);
        }
      }
    } catch {
      // ignore
    }
  }
  return { remoteHosts, modelOrigins, nonModelOrigins };
}

function isModelApiHttpSpan(
  span: CapturedSpan,
  info: UpstreamInfo,
): boolean {
  if (!isHttpClientSpan(span)) return false;

  const serverAddr = asNonEmptyString(span.data["server.address"]);
  const rawUrlText =
    asNonEmptyString(span.data["url.full"]) ??
    asNonEmptyString(span.data["http.url"]) ??
    asNonEmptyString(span.description);
  let parsedSpanUrl: URL | undefined;
  if (rawUrlText) {
    const urlMatch = /https?:\/\/\S+/.exec(rawUrlText);
    if (urlMatch) {
      try {
        parsedSpanUrl = new URL(urlMatch[0]);
      } catch {
        // ignore unparseable URL
      }
    }
  }

  const rawPort = span.data["server.port"];
  const portSuffix =
    typeof rawPort === "number" || (typeof rawPort === "string" && /^\d+$/.test(rawPort))
      ? `:${rawPort}`
      : "";
  const spanOrigin = parsedSpanUrl?.host ?? (serverAddr ? `${serverAddr}${portSuffix}` : undefined);
  const spanHostname = parsedSpanUrl?.hostname ?? serverAddr;

  if (spanOrigin && info.nonModelOrigins.has(spanOrigin)) {
    return false;
  }
  if (spanOrigin && info.modelOrigins.has(spanOrigin)) {
    return true;
  }
  if (spanHostname && info.remoteHosts.has(spanHostname) && spanHostname !== "api.acmepay.test") {
    return true;
  }

  const urlPathText = parsedSpanUrl ? `${parsedSpanUrl.pathname}${parsedSpanUrl.search}` : rawUrlText;
  if (urlPathText && MODEL_API_PATH_REGEX.test(urlPathText)) {
    return true;
  }
  return false;
}

function isMcpToolCallSpan(span: CapturedSpan): boolean {
  if (span.op !== "mcp.server") return false;
  const method = asNonEmptyString(span.data["mcp.method.name"]);
  if (method) return method === "tools/call";
  const desc = span.description?.trim() ?? "";
  if (desc) {
    if (desc.startsWith("tools/call")) return true;
    if (
      /^(?:resources|prompts|notifications|logging|completion|roots|sampling)\//i.test(desc) ||
      /^(?:tools\/list|initialize|ping)\b/i.test(desc)
    ) {
      return false;
    }
  }
  return Boolean(
    asNonEmptyString(span.data["gen_ai.tool.name"]) ||
    asNonEmptyString(span.data["mcp.tool.name"]),
  );
}

export function isRetrievalSpan(span: CapturedSpan): boolean {
  if (span.op === "gen_ai.memory.client" || getOperationName(span) === "search_memory") {
    return Boolean(asNonEmptyString(span.data["gen_ai.memory.store.id"]));
  }
  return isDbSpan(span) && Boolean(asNonEmptyString(span.data["db.system.name"]));
}

function parseJsonValue(raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

interface ToolCallCountState {
  chatKeys: Set<string>;
  chatDeltaSlotToId: Map<string, string>;
  responsesKeys: Set<string>;
  anthropicKeys: Set<string>;
  geminiCount: number;
}

function collectToolCallsFromResponseObject(
  obj: Record<string, unknown>,
  state: ToolCallCountState,
): void {
  if (Array.isArray(obj.choices)) {
    for (let cIdx = 0; cIdx < obj.choices.length; cIdx++) {
      const choice = obj.choices[cIdx];
      if (!isPlainObject(choice)) continue;
      const choiceKey = typeof choice.index === "number" ? choice.index : cIdx;
      const msg = isPlainObject(choice.message) ? choice.message : undefined;
      if (msg && Array.isArray(msg.tool_calls)) {
        for (let tIdx = 0; tIdx < msg.tool_calls.length; tIdx++) {
          const tc = msg.tool_calls[tIdx];
          if (!isPlainObject(tc)) continue;
          const id = asNonEmptyString(tc.id);
          const key = id
            ? `id:${id}`
            : typeof tc.index === "number"
              ? `idx:${choiceKey}:${tc.index}`
              : `msg:${choiceKey}:${tIdx}`;
          state.chatKeys.add(key);
        }
      }
      const delta = isPlainObject(choice.delta) ? choice.delta : undefined;
      if (delta && Array.isArray(delta.tool_calls)) {
        for (let tIdx = 0; tIdx < delta.tool_calls.length; tIdx++) {
          const tc = delta.tool_calls[tIdx];
          if (!isPlainObject(tc)) continue;
          const id = asNonEmptyString(tc.id);
          const hasIdx = typeof tc.index === "number";
          const slot = hasIdx ? `${choiceKey}:${tc.index}` : undefined;
          if (slot && id) {
            state.chatDeltaSlotToId.set(slot, id);
            state.chatKeys.delete(`delta:${slot}`);
          }
          const mappedId = slot ? state.chatDeltaSlotToId.get(slot) : undefined;
          const key = mappedId
            ? `id:${mappedId}`
            : id
              ? `id:${id}`
              : slot
                ? `delta:${slot}`
                : `delta:${choiceKey}:${tIdx}`;
          state.chatKeys.add(key);
        }
      }
    }
  }

  const nestedResponse = isPlainObject(obj.response) ? obj.response : undefined;
  const outputList = Array.isArray(obj.output)
    ? obj.output
    : nestedResponse && Array.isArray(nestedResponse.output)
      ? nestedResponse.output
      : undefined;
  if (outputList) {
    for (let oIdx = 0; oIdx < outputList.length; oIdx++) {
      const item = outputList[oIdx];
      if (!isPlainObject(item) || item.type !== "function_call") continue;
      const key =
        asNonEmptyString(item.call_id) ??
        asNonEmptyString(item.id) ??
        `out:${oIdx}`;
      state.responsesKeys.add(key);
    }
  }
  if (
    (obj.type === "response.output_item.added" || obj.type === "response.output_item.done") &&
    isPlainObject(obj.item) &&
    obj.item.type === "function_call"
  ) {
    const key =
      asNonEmptyString(obj.item.call_id) ??
      asNonEmptyString(obj.item.id) ??
      `out:${typeof obj.output_index === "number" ? obj.output_index : 0}`;
    state.responsesKeys.add(key);
  }

  const anthropicMsg = isPlainObject(obj.message) ? obj.message : undefined;
  const contentList = Array.isArray(obj.content)
    ? obj.content
    : anthropicMsg && Array.isArray(anthropicMsg.content)
      ? anthropicMsg.content
      : undefined;
  if (contentList) {
    for (let cIdx = 0; cIdx < contentList.length; cIdx++) {
      const block = contentList[cIdx];
      if (!isPlainObject(block) || block.type !== "tool_use") continue;
      const key = asNonEmptyString(block.id) ?? `idx:${cIdx}`;
      state.anthropicKeys.add(key);
    }
  }
  if (
    obj.type === "content_block_start" &&
    isPlainObject(obj.content_block) &&
    obj.content_block.type === "tool_use"
  ) {
    const key =
      asNonEmptyString(obj.content_block.id) ??
      `idx:${typeof obj.index === "number" ? obj.index : 0}`;
    state.anthropicKeys.add(key);
  }

  const candidates = Array.isArray(obj.candidates)
    ? obj.candidates
    : nestedResponse && Array.isArray(nestedResponse.candidates)
      ? nestedResponse.candidates
      : undefined;
  if (candidates) {
    for (const cand of candidates) {
      if (!isPlainObject(cand)) continue;
      const candContent = isPlainObject(cand.content) ? cand.content : undefined;
      if (!candContent || !Array.isArray(candContent.parts)) continue;
      for (const part of candContent.parts) {
        if (isPlainObject(part) && part.functionCall !== undefined && part.functionCall !== null) {
          state.geminiCount++;
        }
      }
    }
  }
}

function countRecordedModelToolCalls(calls: RecordedHttpCall[]): number {
  let total = 0;
  for (const call of calls) {
    if (!isModelInferenceCall(call) || !call.responseText) continue;
    const trimmed = call.responseText.trim();
    if (!trimmed) continue;

    const state: ToolCallCountState = {
      chatKeys: new Set<string>(),
      chatDeltaSlotToId: new Map<string, string>(),
      responsesKeys: new Set<string>(),
      anthropicKeys: new Set<string>(),
      geminiCount: 0,
    };

    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (isPlainObject(item)) collectToolCallsFromResponseObject(item, state);
          }
        } else if (isPlainObject(parsed)) {
          collectToolCallsFromResponseObject(parsed, state);
        }
      } catch {
        // ignore unparseable JSON response
      }
    } else {
      for (const rawLine of trimmed.split("\n")) {
        const line = rawLine.trim();
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;
        try {
          const parsed = JSON.parse(payload) as unknown;
          if (isPlainObject(parsed)) {
            collectToolCallsFromResponseObject(parsed, state);
          }
        } catch {
          // ignore non-json SSE data
        }
      }
    }

    total +=
      state.chatKeys.size +
      state.responsesKeys.size +
      state.anthropicKeys.size +
      state.geminiCount;
  }
  return total;
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === "object" && !Array.isArray(val);
}

function unwrapEvaluationPayload(parsed: unknown): unknown {
  if (!Array.isArray(parsed) || parsed.length === 0) return parsed;
  const first = parsed[0];
  let current: unknown = parsed;
  if (isPlainObject(first) && "role" in first && "content" in first) {
    const unwrapped: unknown[] = [];
    let sawArrayContent = false;
    for (const msg of parsed) {
      if (!isPlainObject(msg) || !("content" in msg)) return undefined;
      const content = msg.content;
      const inner = typeof content === "string" ? parseJsonValue(content) : content;
      if (inner === undefined) return undefined;
      if (Array.isArray(inner)) {
        sawArrayContent = true;
        unwrapped.push(...inner);
      } else {
        unwrapped.push(inner);
      }
    }
    current = sawArrayContent || unwrapped.length !== 1 ? unwrapped : unwrapped[0];
  }
  if (
    Array.isArray(current) &&
    current.length === 1 &&
    isPlainObject(current[0]) &&
    ("questions" in current[0] ||
      "answers" in current[0] ||
      "decisions" in current[0] ||
      "results" in current[0])
  ) {
    return current[0];
  }
  return current;
}

function extractQuestionsContainer(
  raw: unknown,
):
  | { kind: "keyed"; map: Record<string, Record<string, unknown>> }
  | { kind: "array"; list: Array<Record<string, unknown>> }
  | undefined {
  const parsed = unwrapEvaluationPayload(parseJsonValue(raw));
  if (parsed === undefined) return undefined;

  if (isPlainObject(parsed)) {
    const qField = parsed.questions ?? parsed;
    if (isPlainObject(qField)) {
      const entries = Object.entries(qField);
      const isTypedSingle = !("questions" in parsed) && typeof qField.type === "string";
      if (!isTypedSingle && entries.length > 0 && entries.every(([, v]) => isPlainObject(v))) {
        if (
          !("questions" in parsed) &&
          entries.length === 1 &&
          entries[0][0] === "criteria" &&
          !Object.values(entries[0][1] as Record<string, unknown>).some(isPlainObject)
        ) {
          return { kind: "array", list: [qField] };
        }
        return { kind: "keyed", map: qField as Record<string, Record<string, unknown>> };
      }
      if (
        !("questions" in parsed) &&
        (typeof qField.type === "string" ||
          Array.isArray(qField.choices) ||
          Array.isArray(qField.options) ||
          isPlainObject(qField.criteria))
      ) {
        return { kind: "array", list: [qField] };
      }
      return undefined;
    }
    if (Array.isArray(qField)) {
      if (qField.length === 0 || !qField.every(isPlainObject)) return undefined;
      return { kind: "array", list: qField };
    }
    return { kind: "array", list: [parsed] };
  }

  if (Array.isArray(parsed) && parsed.length > 0 && parsed.every(isPlainObject)) {
    return { kind: "array", list: parsed };
  }
  return undefined;
}

export function extractAnswersContainer(
  raw: unknown,
):
  | { kind: "keyed"; map: Record<string, unknown> }
  | { kind: "array"; list: unknown[] }
  | undefined {
  const parsed = unwrapEvaluationPayload(parseJsonValue(raw));
  if (parsed === undefined) return undefined;

  if (isPlainObject(parsed)) {
    const aField = parsed.answers ?? parsed.decisions ?? parsed.results ?? parsed;
    if (Array.isArray(aField)) {
      return aField.length > 0 ? { kind: "array", list: aField } : undefined;
    }
    if (isPlainObject(aField)) {
      if (
        !("answers" in parsed || "decisions" in parsed || "results" in parsed) &&
        ("confidence" in aField ||
          "choice" in aField ||
          "answer" in aField ||
          "decision" in aField ||
          "noul" in aField ||
          "score" in aField) &&
        !Object.values(aField).every(isPlainObject)
      ) {
        return { kind: "array", list: [aField] };
      }
      return Object.keys(aField).length > 0 ? { kind: "keyed", map: aField } : undefined;
    }
    return { kind: "array", list: [aField] };
  }

  if (Array.isArray(parsed) && parsed.length > 0) {
    return { kind: "array", list: parsed };
  }
  return undefined;
}

function allowedOptionValues(question: Record<string, unknown>): string[] | undefined {
  if (isPlainObject(question.criteria)) {
    const keys = Object.keys(question.criteria);
    return keys.length > 0 ? keys : undefined;
  }
  const rawOpts = question.choices ?? question.options;
  if (!Array.isArray(rawOpts) || rawOpts.length === 0) return undefined;
  const out: string[] = [];
  for (const opt of rawOpts) {
    if (typeof opt === "string" || typeof opt === "number" || typeof opt === "boolean") {
      out.push(String(opt));
    } else if (isPlainObject(opt)) {
      const val = opt.id ?? opt.value ?? opt.label ?? opt.name;
      if (val !== undefined && val !== null) out.push(String(val));
    }
  }
  return out.length > 0 ? out : undefined;
}

function validateSingleAnswer(
  spanId: string,
  qLabel: string,
  q: Record<string, unknown>,
  ans: unknown,
): string | undefined {
  if (ans === undefined || ans === null) {
    return `${spanId}: question "${qLabel}" is missing an answer`;
  }
  const ansRec = isPlainObject(ans) ? ans : undefined;

  if (ansRec && ansRec.confidence !== undefined) {
    if (
      typeof ansRec.confidence !== "number" ||
      !Number.isFinite(ansRec.confidence) ||
      ansRec.confidence < 0 ||
      ansRec.confidence > 1
    ) {
      return `${spanId}: confidence "${String(ansRec.confidence)}" must be a number between 0 and 1`;
    }
  }

  // TypeSafe calls a yes/no question "noul" and answers { noul }; the AI SDK calls it "boolean" and answers { probability }.
  if (q.type === "noul" || q.type === "boolean") {
    if (ansRec && typeof ansRec.noul === "number") {
      if (!Number.isFinite(ansRec.noul) || ansRec.noul < 0 || ansRec.noul > 1) {
        return `${spanId}: noul probability "${ansRec.noul}" must be between 0 and 1`;
      }
      return undefined;
    }
    if (ansRec && typeof ansRec.probability === "number") {
      return ansRec.probability >= 0 && ansRec.probability <= 1
        ? undefined
        : `${spanId}: probability "${ansRec.probability}" must be between 0 and 1`;
    }
    const boolOrNum = ansRec ? (ansRec.answer ?? ansRec.value ?? ansRec.result) : ans;
    if (typeof boolOrNum === "boolean") return undefined;
    if (typeof boolOrNum === "number" && Number.isFinite(boolOrNum) && boolOrNum >= 0 && boolOrNum <= 1) {
      return undefined;
    }
    return `${spanId}: question "${qLabel}" (${q.type}) missing valid probability/boolean answer`;
  }

  if (q.type === "score") {
    const scoreVal = ansRec ? (ansRec.score ?? ansRec.answer ?? ansRec.value) : ans;
    if (typeof scoreVal !== "number" || !Number.isFinite(scoreVal)) {
      return `${spanId}: question "${qLabel}" (score) missing finite numeric score`;
    }
    return undefined;
  }

  const ansVal = ansRec
    ? (ansRec.choice ?? ansRec.answer ?? ansRec.value ?? ansRec.decision ?? ansRec.result)
    : ans;
  if (ansVal === undefined || ansVal === null || String(ansVal).trim() === "") {
    return `${spanId}: question "${qLabel}" has an empty answer`;
  }
  if (!ansRec || typeof ansRec.confidence !== "number" || !Number.isFinite(ansRec.confidence)) {
    return `${spanId}: question "${qLabel}" is missing confidence between 0 and 1`;
  }
  const allowed = allowedOptionValues(q);
  if (allowed && !allowed.includes(String(ansVal))) {
    return `${spanId}: answer "${String(ansVal)}" not in allowed options [${allowed.join(", ")}]`;
  }
  return undefined;
}

function validateDecisionSpan(span: CapturedSpan): string | undefined {
  const questions = extractQuestionsContainer(span.data["gen_ai.input.messages"]);
  if (!questions) {
    return `${span.span_id}: gen_ai.input.messages did not parse into structured questions`;
  }
  const answers = extractAnswersContainer(span.data["gen_ai.output.messages"]);
  if (!answers) {
    return `${span.span_id}: gen_ai.output.messages did not parse into structured answers`;
  }

  if (questions.kind === "keyed") {
    if (answers.kind !== "keyed") {
      return `${span.span_id}: keyed questions require keyed answers object`;
    }
    for (const [qKey, qObj] of Object.entries(questions.map)) {
      const err = validateSingleAnswer(span.span_id, qKey, qObj, answers.map[qKey]);
      if (err) return err;
    }
    return undefined;
  }

  if (answers.kind !== "array") {
    return `${span.span_id}: array questions require array answers`;
  }
  if (answers.list.length < questions.list.length) {
    return `${span.span_id}: expected ${questions.list.length} answer(s), got ${answers.list.length}`;
  }
  const anyAnswerHasKey = answers.list.some(
    (a) =>
      isPlainObject(a) &&
      (asNonEmptyString(a.id) !== undefined || asNonEmptyString(a.key) !== undefined),
  );
  const questionKeys = new Set(
    questions.list
      .map((q) => asNonEmptyString(q.id) ?? asNonEmptyString(q.key))
      .filter((k): k is string => k !== undefined),
  );
  for (let i = 0; i < questions.list.length; i++) {
    const q = questions.list[i];
    const qKey = asNonEmptyString(q.id) ?? asNonEmptyString(q.key);
    let ans: unknown;
    if (qKey !== undefined && anyAnswerHasKey) {
      ans = answers.list.find(
        (a) =>
          isPlainObject(a) &&
          (asNonEmptyString(a.id) === qKey || asNonEmptyString(a.key) === qKey),
      );
    } else {
      const candidate = answers.list[i];
      const candidateKey = isPlainObject(candidate)
        ? (asNonEmptyString(candidate.id) ?? asNonEmptyString(candidate.key))
        : undefined;
      ans =
        candidateKey !== undefined &&
        ((qKey !== undefined && candidateKey !== qKey) ||
          (qKey === undefined && questionKeys.has(candidateKey)))
          ? undefined
          : candidate;
    }
    const err = validateSingleAnswer(span.span_id, qKey ?? String(i + 1), q, ans);
    if (err) return err;
  }
  return undefined;
}

function validateCodingFactoryTicket(
  convId: string,
  allSpans: CapturedSpan[],
): boolean {
  for (const s of allSpans) {
    const explicit =
      asNonEmptyString(s.data["factory.ticket"]) ??
      asNonEmptyString(s.data["factory.ticket_key"]);
    if (explicit) return convId === explicit;
  }
  return /^(?:[a-z0-9_.-]+:)?[A-Z][A-Z0-9_.-]*-\d+$|^(?:[a-z0-9_.-]+:)?[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+#\d+$/.test(
    convId,
  );
}

export function evaluateRowChecks(
  defs: ContractCheckDef[],
  ctx: EvaluationContext,
): CheckResult[] {
  const { tree, manifest, scenarioName, capture } = ctx;
  const results: CheckResult[] = [];
  const turnTraceIds = new Set<string>();
  const turnSpans: CapturedSpan[] = [];
  for (const turn of tree.turns) {
    for (const tid of turn.traceIds) turnTraceIds.add(tid);
    turnSpans.push(...turn.spans);
  }

  for (const def of defs) {
    switch (def.id) {
      // --- chat ---
      case "app-spans-under-tool": {
        const upstreamInfo = getUpstreamInfo(ctx);
        const toolSpans = turnSpans.filter(isToolSpan);
        const underTool = (s: CapturedSpan) => findAncestors(s, tree.byKey).some(isToolSpan);
        // An app also queries its database outside its tools. Only a span that starts while a tool runs can be that tool's.
        const startsDuringTool = (s: CapturedSpan) =>
          toolSpans.some(
            (t) => t.trace_id === s.trace_id && s.start_timestamp >= t.start_timestamp && s.start_timestamp <= t.timestamp,
          );
        const candidateAppSpans = turnSpans.filter(
          (s) =>
            (isDbSpan(s) || (isHttpClientSpan(s) && !isModelApiHttpSpan(s, upstreamInfo))) &&
            (underTool(s) || startsDuringTool(s)),
        );
        if (candidateAppSpans.length === 0) {
          if (isProviderErrorScenario(scenarioName)) {
            results.push(makeResult(def, "skipped", "No tool app spans expected in provider-error."));
          } else if (manifest.toolIO === "in-memory" && toolSpans.length) {
            results.push(makeResult(def, "skipped", "The lookup runs in memory without database or HTTP calls."));
          } else {
            results.push(makeResult(def, "inconclusive", "No database or app HTTP spans captured while a tool ran."));
          }
          break;
        }
        const outsideTool = candidateAppSpans.filter((s) => !underTool(s));
        results.push(
          outsideTool.length === 0
            ? makeResult(def, "pass", `All ${candidateAppSpans.length} app DB/HTTP span(s) descend from execute_tool.`, candidateAppSpans.map((s) => s.span_id))
            : makeResult(def, "fail", `${outsideTool.length} app DB/HTTP span(s) are not under an execute_tool span.`, outsideTool.map((s) => s.span_id)),
        );
        break;
      }

      case "provider-error-is-issue": {
        if (!isProviderErrorScenario(scenarioName)) {
          results.push(makeResult(def, "skipped", "Applies only to provider-error scenario."));
          break;
        }
        const modelSpans = tree.spans.filter(isModelCallSpan);
        const failedModelSpans = modelSpans.filter(isErrorStatus);
        if (failedModelSpans.length === 0) {
          results.push(makeResult(def, "fail", "No failed model-call span captured in provider-error.", modelSpans.map((s) => s.span_id)));
          break;
        }
        const matchingEvent = capture.events.find((e) =>
          failedModelSpans.some((s) => e.trace_id === s.trace_id),
        );
        results.push(
          matchingEvent
            ? makeResult(def, "pass", `Failed model-call span and matching trace error event captured.`, failedModelSpans.map((s) => s.span_id))
            : makeResult(def, "fail", `Failed model-call span captured, but no error event in the same trace.`, failedModelSpans.map((s) => s.span_id)),
        );
        break;
      }

      // --- multi-agent ---
      case "distinct-agent-names": {
        const agents = tree.spans.filter(isAgentSpan);
        if (agents.length === 0) {
          results.push(makeResult(def, "inconclusive", "No invoke_agent spans captured."));
          break;
        }
        const allowed = new Set(manifest.agents);
        const names = new Set<string>();
        const invalid: string[] = [];
        for (const a of agents) {
          const name = asNonEmptyString(a.data["gen_ai.agent.name"]);
          if (name) {
            names.add(name);
            if (!allowed.has(name)) invalid.push(name);
          }
        }
        if (invalid.length > 0) {
          results.push(makeResult(def, "fail", `Undeclared agent name(s): ${invalid.join(", ")}`, agents.map((a) => a.span_id)));
        } else if (names.size < 2) {
          results.push(makeResult(def, "fail", `Expected at least 2 distinct agent names, got ${names.size}.`, agents.map((a) => a.span_id)));
        } else {
          results.push(makeResult(def, "pass", `${names.size} distinct agent names: ${[...names].join(", ")}.`, agents.map((a) => a.span_id)));
        }
        break;
      }

      case "subagent-nested": {
        if (manifest.delegation === "cross-process") {
          results.push(makeResult(def, "skipped", "Workers run in separate processes (checked by cross-process-link)."));
          break;
        }
        const agents = tree.spans.filter(isAgentSpan);
        if (agents.length < 2) {
          results.push(makeResult(def, "inconclusive", "Fewer than 2 invoke_agent spans captured."));
          break;
        }
        const expectedTurns = manifest.scenarios[ctx.scenarioName]?.turns;
        const agentTraces = [...tree.aiTraces.entries()].filter(([, traceSpans]) =>
          traceSpans.some(isAgentSpan),
        );
        const traceSummaries = agentTraces.map(([, traceSpans]) => {
          const traceAgents = traceSpans.filter(isAgentSpan);
          const traceRoots = traceAgents.filter((a) => !findAncestors(a, tree.byKey).some(isAgentSpan));
          const traceSubagents = traceAgents.filter((a) => findAncestors(a, tree.byKey).some(isAgentSpan));
          return { traceSpans, traceAgents, traceRoots, traceSubagents };
        });
        const roots = traceSummaries.flatMap((t) => t.traceRoots);
        const subagents = traceSummaries.flatMap((t) => t.traceSubagents);
        if (subagents.length >= 1 && traceSummaries.length >= 1) {
          const unnestedRootTraces = traceSummaries.filter((t) => t.traceRoots.length !== 1);
          const extraTraceRoots =
            expectedTurns !== undefined && traceSummaries.length > expectedTurns
              ? traceSummaries.slice(expectedTurns).flatMap((t) => t.traceRoots)
              : [];
          const orchestratorNames = new Set(
            traceSummaries
              .filter((t) => t.traceRoots.length === 1 && t.traceSubagents.length >= 1)
              .map((t) => asNonEmptyString(t.traceRoots[0]?.data["gen_ai.agent.name"]))
              .filter((n): n is string => Boolean(n)),
          );
          const straySingleRootTraces =
            orchestratorNames.size > 0
              ? traceSummaries.filter((t) => {
                  if (t.traceRoots.length !== 1 || t.traceSubagents.length > 0) return false;
                  const rootName = asNonEmptyString(t.traceRoots[0]?.data["gen_ai.agent.name"]);
                  return !rootName || !orchestratorNames.has(rootName);
                })
              : [];

          if (
            unnestedRootTraces.length === 0 &&
            extraTraceRoots.length === 0 &&
            straySingleRootTraces.length === 0
          ) {
            results.push(
              makeResult(
                def,
                "pass",
                `${subagents.length} subagent span(s) nested under orchestrator.`,
                subagents.map((s) => s.span_id),
              ),
            );
            break;
          }

          const offendingIds = [
            ...unnestedRootTraces.flatMap((t) => t.traceRoots.map((r) => r.span_id)),
            ...straySingleRootTraces.flatMap((t) => t.traceRoots.map((r) => r.span_id)),
            ...extraTraceRoots.map((r) => r.span_id),
          ];
          results.push(
            makeResult(
              def,
              "fail",
              "Found un-nested top-level agent span(s); every in-process subagent must descend from the orchestrator in the same trace.",
              offendingIds.length > 0 ? offendingIds : agents.map((s) => s.span_id),
            ),
          );
          break;
        }
        if (subagents.length === 0 && roots.length >= 2) {
          const withinTurnBudget =
            expectedTurns === undefined || traceSummaries.length <= expectedTurns;
          const isSequentialSiblingHandoff =
            withinTurnBudget &&
            traceSummaries.length >= 1 &&
            traceSummaries.every(({ traceSpans, traceAgents, traceRoots }) => {
              const traceDistinctNames = new Set(
                traceAgents
                  .map((a) => asNonEmptyString(a.data["gen_ai.agent.name"]))
                  .filter((n): n is string => Boolean(n)),
              );
              if (traceDistinctNames.size < 2) return false;
              const topAgents = [...traceRoots].sort((a, b) => a.start_timestamp - b.start_timestamp);
              if (topAgents.length < 2) return false;
              const parentIds = new Set(topAgents.map((a) => a.parent_span_id ?? ""));
              if (parentIds.size !== 1) return false;
              for (let i = 1; i < topAgents.length; i++) {
                const prev = topAgents[i - 1];
                const curr = topAgents[i];
                const prevModels = traceSpans.filter(
                  (s) =>
                    isModelCallSpan(s) &&
                    findAncestors(s, tree.byKey).some((a) => a.span_id === prev.span_id),
                );
                if (prevModels.length === 0) return false;
                const lastModelEnd = prevModels.reduce(
                  (max, m) => Math.max(max, m.timestamp),
                  -Infinity,
                );
                if (curr.start_timestamp < lastModelEnd) {
                  return false;
                }
              }
              return true;
            });
          if (isSequentialSiblingHandoff) {
            results.push(
              makeResult(
                def,
                "skipped",
                "Sibling handoff topology (no nested subagents; checked by handoff-order).",
                roots.map((s) => s.span_id),
              ),
            );
            break;
          }
        }
        results.push(
          makeResult(def, "fail", `Subagent spans are not nested under an orchestrator invoke_agent span.`, agents.map((s) => s.span_id)),
        );
        break;
      }

      case "handoff-order": {
        const agents = tree.spans.filter(isAgentSpan).sort((a, b) => a.start_timestamp - b.start_timestamp);
        if (agents.length < 2) {
          results.push(makeResult(def, "skipped", "Fewer than 2 agent spans for handoff ordering."));
          break;
        }
        // Check sibling agent handoffs in the same trace.
        let ordered = true;
        const checkedIds: string[] = [];
        const missingSourceModelIds: string[] = [];
        for (const [traceId, traceSpans] of tree.aiTraces.entries()) {
          const topAgents = traceSpans
            .filter((s) => isAgentSpan(s) && !findAncestors(s, tree.byKey).some(isAgentSpan))
            .sort((a, b) => a.start_timestamp - b.start_timestamp);
          if (topAgents.length < 2) continue;
          for (let i = 1; i < topAgents.length; i++) {
            const prev = topAgents[i - 1];
            const curr = topAgents[i];
            checkedIds.push(prev.span_id, curr.span_id);
            const prevModelCalls = traceSpans.filter(
              (s) =>
                isModelCallSpan(s) &&
                s.trace_id === traceId &&
                findAncestors(s, tree.byKey).some((a) => a.span_id === prev.span_id),
            );
            if (prevModelCalls.length === 0) {
              missingSourceModelIds.push(prev.span_id);
              continue;
            }
            const lastModelEnd = prevModelCalls.reduce(
              (max, m) => Math.max(max, m.timestamp),
              -Infinity,
            );
            if (curr.start_timestamp < lastModelEnd) ordered = false;
          }
        }
        if (checkedIds.length === 0) {
          results.push(makeResult(def, "skipped", "No sibling handoff agent spans."));
        } else if (!ordered) {
          results.push(
            makeResult(def, "fail", "Target agent started before source agent's last model call.", checkedIds),
          );
        } else if (missingSourceModelIds.length > 0) {
          results.push(
            makeResult(
              def,
              "inconclusive",
              "Source agent span(s) have no descendant model-call spans to verify handoff ordering.",
              missingSourceModelIds,
            ),
          );
        } else {
          results.push(
            makeResult(def, "pass", "Target agent starts after source agent's last model call.", checkedIds),
          );
        }
        break;
      }

      case "subagent-conversation": {
        const agents = tree.spans.filter(isAgentSpan);
        const subagents = agents.filter((a) => findAncestors(a, tree.byKey).some(isAgentSpan));
        if (subagents.length === 0) {
          results.push(makeResult(def, "skipped", "No nested subagent spans."));
          break;
        }
        const mismatched = subagents.filter((sub) => {
          const root = findAncestors(sub, tree.byKey).filter(isAgentSpan).at(-1);
          const rootConv = root ? asNonEmptyString(root.data["gen_ai.conversation.id"]) : undefined;
          const subConv = asNonEmptyString(sub.data["gen_ai.conversation.id"]);
          return !rootConv || !subConv || rootConv !== subConv;
        });
        results.push(
          mismatched.length === 0
            ? makeResult(def, "pass", `All ${subagents.length} subagent span(s) share orchestrator conversation id.`, subagents.map((s) => s.span_id))
            : makeResult(def, "fail", `${mismatched.length} subagent span(s) do not share orchestrator conversation id.`, mismatched.map((s) => s.span_id)),
        );
        break;
      }

      case "cross-process-link": {
        if (manifest.delegation !== "cross-process") {
          results.push(makeResult(def, "skipped", "Applies only to cross-process delegation."));
          break;
        }
        const agents = tree.spans
          .filter(isAgentSpan)
          .sort((a, b) => a.start_timestamp - b.start_timestamp);
        if (agents.length === 0) {
          results.push(makeResult(def, "fail", "No agent spans captured."));
          break;
        }
        const agentByKey = new Map(agents.map((a) => [spanKey(a.trace_id, a.span_id), a]));
        const hasOutgoingAgentLink = new Set<CapturedSpan>();
        const linkTargetAgents = new Set<CapturedSpan>();
        const ancestorAgents = new Set<CapturedSpan>();

        for (const agent of agents) {
          const ancestors = findAncestors(agent, tree.byKey);
          for (const anc of ancestors) {
            if (isAgentSpan(anc)) ancestorAgents.add(anc);
          }
          for (const sp of [agent, ...ancestors]) {
            for (const link of sp.links ?? []) {
              const target = agentByKey.get(spanKey(link.trace_id, link.span_id));
              if (target && target !== agent) {
                linkTargetAgents.add(target);
                hasOutgoingAgentLink.add(agent);
              }
            }
          }
        }

        const structuralLeads = agents.filter(
          (a) =>
            (linkTargetAgents.has(a) || ancestorAgents.has(a)) &&
            !findAncestors(a, tree.byKey).some(isAgentSpan) &&
            !hasOutgoingAgentLink.has(a),
        );

        let leadAgents: CapturedSpan[];
        if (structuralLeads.length > 0) {
          const leadNames = new Set(
            structuralLeads
              .map((a) => asNonEmptyString(a.data["gen_ai.agent.name"]))
              .filter((n): n is string => n !== undefined),
          );
          const structuralSet = new Set(structuralLeads);
          leadAgents = agents.filter((a) => {
            if (structuralSet.has(a)) return true;
            if (findAncestors(a, tree.byKey).some(isAgentSpan) || hasOutgoingAgentLink.has(a)) {
              return false;
            }
            const name = asNonEmptyString(a.data["gen_ai.agent.name"]);
            return name !== undefined && leadNames.has(name);
          });
        } else {
          const topLevelAgents = agents.filter(
            (a) => !findAncestors(a, tree.byKey).some(isAgentSpan),
          );
          const firstLead = topLevelAgents[0] ?? agents[0];
          const firstName = asNonEmptyString(firstLead.data["gen_ai.agent.name"]);
          leadAgents = agents.filter(
            (a) =>
              a === firstLead ||
              (firstName !== undefined &&
                !findAncestors(a, tree.byKey).some(isAgentSpan) &&
                asNonEmptyString(a.data["gen_ai.agent.name"]) === firstName),
          );
        }
        const leadSet = new Set(leadAgents);
        const leadTraceIds = new Set(leadAgents.map((a) => a.trace_id));
        const leadAgentSpanKeys = new Set(leadAgents.map((a) => spanKey(a.trace_id, a.span_id)));
        const leadTreeAnchorKeys = new Set<string>(leadAgentSpanKeys);
        for (const lead of leadAgents) {
          for (const anc of findAncestors(lead, tree.byKey)) {
            leadTreeAnchorKeys.add(spanKey(anc.trace_id, anc.span_id));
          }
        }
        const workerAgents = agents.filter((a) => !leadSet.has(a));
        if (workerAgents.length === 0) {
          results.push(
            makeResult(
              def,
              "fail",
              "No worker agent spans linked to a lead span.",
              agents.map((a) => a.span_id),
            ),
          );
          break;
        }
        const unlinked = workerAgents.filter((w) => {
          const workerAncestors = findAncestors(w, tree.byKey);
          const continuesLeadTrace =
            leadTraceIds.has(w.trace_id) &&
            workerAncestors.some((anc) =>
              leadTreeAnchorKeys.has(spanKey(anc.trace_id, anc.span_id)),
            );
          if (continuesLeadTrace) return false;
          const hasLeadLink = [w, ...workerAncestors].some((sp) =>
            (sp.links ?? []).some((l) => leadAgentSpanKeys.has(spanKey(l.trace_id, l.span_id))),
          );
          return !hasLeadLink;
        });
        results.push(
          unlinked.length === 0
            ? makeResult(
                def,
                "pass",
                `All ${workerAgents.length} worker span(s) continue lead trace or link to a lead span.`,
                workerAgents.map((w) => w.span_id),
              )
            : makeResult(
                def,
                "fail",
                `${unlinked.length} worker agent span(s) neither continue lead trace nor link to a lead span.`,
                unlinked.map((w) => w.span_id),
              ),
        );
        break;
      }

      // --- background ---
      case "delivered-before-exit": {
        if (tree.turns.length === 0) {
          results.push(makeResult(def, "inconclusive", "No background turns captured."));
          break;
        }
        const issues: string[] = [];
        if (tree.missingParentSpans.length > 0) {
          issues.push(`${tree.missingParentSpans.length} span(s) have a missing parent`);
        }
        for (const t of tree.turns) {
          if (t.roots.length === 0) issues.push(`turn ${t.id} missing root span`);
        }
        const capturedModelCount = tree.spans.filter(isModelCallSpan).length;
        const recordedModelCalls = ctx.recordedCalls.filter(isModelInferenceCall).length;
        if (recordedModelCalls > 0 && capturedModelCount < recordedModelCalls) {
          issues.push(`captured ${capturedModelCount} model-call spans for ${recordedModelCalls} recorded model calls`);
        }
        const capturedToolCount = tree.spans.filter(isToolSpan).length;
        const recordedToolCalls = countRecordedModelToolCalls(ctx.recordedCalls);
        if (recordedToolCalls > 0 && capturedToolCount < recordedToolCalls) {
          issues.push(`captured ${capturedToolCount} execute_tool spans for ${recordedToolCalls} recorded tool calls`);
        }
        results.push(
          issues.length === 0
            ? makeResult(def, "pass", "Root, parent tree, and all recorded model/tool calls delivered before exit.", tree.turns.flatMap((t) => t.roots.map((r) => r.span_id)))
            : makeResult(def, "fail", issues.join("; ")),
        );
        break;
      }

      case "job-root": {
        if (tree.turns.length === 0) {
          results.push(makeResult(def, "inconclusive", "No background turns captured."));
          break;
        }
        const badRoots = tree.turns.flatMap((t) =>
          t.roots.filter(
            (r) =>
              r.op.startsWith("http.server") ||
              !r.description ||
              r.description === "default" ||
              r.description === "<unknown>",
          ),
        );
        results.push(
          badRoots.length === 0
            ? makeResult(def, "pass", "All background runs have non-default job root spans.", tree.turns.flatMap((t) => t.roots.map((r) => r.span_id)))
            : makeResult(def, "fail", `${badRoots.length} background root span(s) generic or http.server.`, badRoots.map((r) => r.span_id)),
        );
        break;
      }

      // --- channel-bot ---
      case "user-on-turn": {
        if (tree.turns.length === 0) {
          results.push(makeResult(def, "inconclusive", "No turns captured."));
          break;
        }
        const bad: string[] = [];
        const checked: string[] = [];
        for (const t of tree.turns) {
          const firstAi = t.spans.filter(isAiSpan).sort((a, b) => a.start_timestamp - b.start_timestamp)[0];
          if (!firstAi) continue;
          checked.push(firstAi.span_id);
          const hasUser = Boolean(
            asNonEmptyString(firstAi.data["user.id"]) ||
              asNonEmptyString(firstAi.data["user.email"]) ||
              asNonEmptyString(firstAi.data["user.name"]) ||
              firstAi.user?.id ||
              firstAi.user?.email ||
              firstAi.user?.username,
          );
          if (!hasUser) bad.push(firstAi.span_id);
        }
        results.push(
          bad.length === 0
            ? makeResult(def, "pass", "First AI span of each turn carries user identity.", checked)
            : makeResult(def, "fail", `${bad.length} turn(s) missing user.id/email/name on earliest AI span.`, bad),
        );
        break;
      }

      // --- rag ---
      case "query-embedded": {
        const embeds = tree.spans.filter(isEmbeddingsSpan);
        results.push(
          embeds.length > 0
            ? makeResult(def, "pass", `${embeds.length} embeddings span(s) captured.`, embeds.map((s) => s.span_id))
            : makeResult(def, "fail", "No embeddings span captured in trace."),
        );
        break;
      }

      case "retrieval-traced": {
        const retrievals = tree.spans.filter(isRetrievalSpan);
        results.push(
          retrievals.length > 0
            ? makeResult(def, "pass", `${retrievals.length} retrieval span(s) captured.`, retrievals.map((s) => s.span_id))
            : makeResult(def, "fail", "No gen_ai.memory.client or db.system.name retrieval span captured."),
        );
        break;
      }

      case "retrieval-before-answer": {
        const retrievals = tree.spans.filter(isRetrievalSpan);
        const answerCalls = tree.spans.filter(
          (s) => isModelCallSpan(s) && !isEmbeddingsSpan(s),
        );
        if (retrievals.length === 0 || answerCalls.length === 0) {
          results.push(makeResult(def, "inconclusive", "Missing retrieval or answer model-call spans."));
          break;
        }
        let matchedTurns = 0;
        let ordered = true;
        const badSpans: string[] = [];
        for (const t of tree.turns) {
          const r = t.spans.filter(isRetrievalSpan);
          const a = t.spans.filter((s) => isModelCallSpan(s) && !isEmbeddingsSpan(s));
          if (r.length === 0 || a.length === 0) continue;
          matchedTurns++;
          const latestRetEnd = Math.max(...r.map((x) => x.timestamp));
          const latestAnsStart = Math.max(...a.map((x) => x.start_timestamp));
          if (latestRetEnd > latestAnsStart) {
            ordered = false;
            badSpans.push(...r.map((x) => x.span_id), ...a.map((x) => x.span_id));
          }
        }
        if (matchedTurns === 0) {
          results.push(
            makeResult(
              def,
              "fail",
              "Retrieval and answer model call were not in the same turn.",
              [...retrievals, ...answerCalls].map((s) => s.span_id),
            ),
          );
        } else {
          results.push(
            ordered
              ? makeResult(def, "pass", "Retrieval span ends before answer model call starts.", [...retrievals, ...answerCalls].map((s) => s.span_id))
              : makeResult(def, "fail", "Answer model call started before retrieval ended.", badSpans),
          );
        }
        break;
      }

      // --- mcp ---
      case "client-tool-span": {
        const clientTools = tree.spans.filter(
          (s) =>
            isToolSpan(s) &&
            s.op !== "mcp.server" &&
            Boolean(asNonEmptyString(s.data["gen_ai.tool.name"])) &&
            !findAncestors(s, tree.byKey).some((a) => a.op === "mcp.server"),
        );
        const mcpToolCalls = tree.spans.filter(isMcpToolCallSpan);
        const recordedToolCalls = countRecordedModelToolCalls(ctx.recordedCalls);
        const minExpected = scenarioName === "call-tools" ? 2 : 1;
        const expectedToolCalls = Math.max(
          minExpected,
          mcpToolCalls.length,
          recordedToolCalls,
        );
        if (clientTools.length === 0) {
          results.push(
            makeResult(def, "fail", "No client-side execute_tool span with gen_ai.tool.name."),
          );
        } else if (clientTools.length < expectedToolCalls) {
          results.push(
            makeResult(
              def,
              "fail",
              `Captured ${clientTools.length} client tool span(s) for ${expectedToolCalls} expected MCP tool call(s).`,
              clientTools.map((s) => s.span_id),
            ),
          );
        } else {
          results.push(
            makeResult(
              def,
              "pass",
              `${clientTools.length} client tool span(s) captured for ${expectedToolCalls} expected MCP tool call(s).`,
              clientTools.map((s) => s.span_id),
            ),
          );
        }
        break;
      }

      case "server-in-client-trace": {
        const mcpServers = tree.spans.filter((s) => s.op === "mcp.server");
        const toolRequests = mcpServers.filter(isMcpToolCallSpan);
        const expected = scenarioName === "call-tools" ? 2 : 1;
        if (toolRequests.length < expected) {
          results.push(makeResult(def, "fail", `Expected at least ${expected} MCP server tool request(s), captured ${toolRequests.length}.`));
          break;
        }
        const isUnderMcpServer = (sp: CapturedSpan): boolean =>
          findAncestors(sp, tree.byKey).some((a) => a.op === "mcp.server");
        const rootOf = (sp: CapturedSpan): CapturedSpan =>
          findAncestors(sp, tree.byKey).at(-1) ?? sp;
        const client = tree.spans.filter(s => s.op !== "mcp.server" && isAiSpan(s) && !isUnderMcpServer(s));
        const roots = new Set(client.map(rootOf));
        const tools = new Set(client.filter(isToolSpan));
        const matched = new Set<CapturedSpan>();
        const bad = mcpServers.filter(server => {
          if (!roots.has(rootOf(server))) return true;
          if (!isMcpToolCallSpan(server) || !tools.size) return false;
          const tool = findAncestors(server, tree.byKey).find(a => tools.has(a));
          const name = asNonEmptyString(server.data["mcp.tool.name"] ?? server.data["gen_ai.tool.name"]);
          if (!tool || matched.has(tool) || !name || name !== tool.data["gen_ai.tool.name"] ||
              isErrorStatus(tool) !== isErrorStatus(server)) return true;
          matched.add(tool);
          return false;
        });
        const unmatched = [...tools].filter(tool => !matched.has(tool));
        const failures = [...bad, ...unmatched];
        results.push(
          failures.length
            ? makeResult(def, "fail", `${bad.length} server requests outside the client trace or under the wrong tool. ${unmatched.length} client calls without a matching server name and status.`, failures.map(s => s.span_id))
            : makeResult(def, "pass", tools.size
              ? `${matched.size}/${tools.size} client calls matched distinct server requests by parent, name and status.`
              : "Server requests share the client root. No client tool spans to pair.", mcpServers.map(s => s.span_id)),
        );
        break;
      }

      case "mcp-tool-error": {
        if (scenarioName !== "tool-failure") {
          results.push(makeResult(def, "skipped", "Applies only to tool-failure scenario."));
          break;
        }
        const mcpError = tree.spans.filter(
          (s) =>
            isMcpToolCallSpan(s) &&
            isErrorStatus(s) &&
            s.data["error.type"] === "tool_error",
        );
        if (mcpError.length === 0) {
          results.push(makeResult(def, "fail", "Expected mcp.server span with error status and error.type='tool_error'."));
          break;
        }
        const isUnderMcpServer = (sp: CapturedSpan): boolean =>
          findAncestors(sp, tree.byKey).some((a) => a.op === "mcp.server");
        const clientTools = tree.spans.filter(
          (s) => isToolSpan(s) && s.op !== "mcp.server" && !isUnderMcpServer(s),
        );
        if (clientTools.length === 0) {
          results.push(
            makeResult(def, "pass", "mcp.server span has error status and error.type='tool_error'.", mcpError.map((s) => s.span_id)),
          );
          break;
        }
        const clientToolSet = new Set(clientTools);
        const parentTools = mcpError.flatMap((s) =>
          findAncestors(s, tree.byKey).filter((a) => clientToolSet.has(a)),
        );
        const isValidClientTool = (t: CapturedSpan): boolean =>
          isErrorStatus(t) && t.data["error.type"] === "tool_error";
        if (parentTools.length > 0) {
          const badClientTools = parentTools.filter((t) => !isValidClientTool(t));
          results.push(
            badClientTools.length === 0
              ? makeResult(
                  def,
                  "pass",
                  "mcp.server and client execute_tool spans have error status and error.type='tool_error'.",
                  [...mcpError.map((s) => s.span_id), ...parentTools.map((s) => s.span_id)],
                )
              : makeResult(
                  def,
                  "fail",
                  "Client execute_tool span missing error status or error.type='tool_error'.",
                  badClientTools.map((s) => s.span_id),
                ),
          );
        } else {
          const validClientTools = clientTools.filter(isValidClientTool);
          results.push(
            validClientTools.length > 0
              ? makeResult(
                  def,
                  "pass",
                  "mcp.server and client execute_tool spans have error status and error.type='tool_error'.",
                  [...mcpError.map((s) => s.span_id), ...validClientTools.map((s) => s.span_id)],
                )
              : makeResult(
                  def,
                  "fail",
                  "Client execute_tool span missing error status or error.type='tool_error'.",
                  clientTools.map((s) => s.span_id),
                ),
          );
        }
        break;
      }

      // --- classifier ---
      case "decision-span": {
        const decides = tree.spans.filter(
          (s) => s.op === "gen_ai.decide" && getOperationName(s) === "decide",
        );
        results.push(
          decides.length >= 1
            ? makeResult(def, "pass", `${decides.length} gen_ai.decide span(s) captured.`, decides.map((s) => s.span_id))
            : makeResult(def, "fail", "Expected gen_ai.decide span with gen_ai.operation.name=decide."),
        );
        break;
      }

      case "decision-before-agent": {
        if (scenarioName === "out-of-scope" || isProviderErrorScenario(scenarioName)) {
          results.push(makeResult(def, "skipped", `No agent or routed call expected in ${scenarioName}.`));
          break;
        }
        const decides = tree.spans.filter(isDecideSpan).sort((a, b) => a.start_timestamp - b.start_timestamp);
        const agents = tree.spans
          .filter((s) => isAgentSpan(s) && !findAncestors(s, tree.byKey).some(isAgentSpan))
          .sort((a, b) => a.start_timestamp - b.start_timestamp);
        if (decides.length === 0 || agents.length === 0) {
          results.push(makeResult(def, "inconclusive", "Missing decide or agent span."));
          break;
        }
        const gate = decides[0];
        const agent = agents[0];
        const isSiblingOk =
          gate.trace_id === agent.trace_id &&
          gate.parent_span_id === agent.parent_span_id &&
          gate.timestamp <= agent.start_timestamp;
        const isInAgentRouter =
          gate.trace_id === agent.trace_id &&
          findAncestors(gate, tree.byKey).some((a) => a.span_id === agent.span_id);
        const hasRoutedModelAfterGate =
          isInAgentRouter &&
          tree.spans.some(
            (m) =>
              isModelCallSpan(m) &&
              !isDecideSpan(m) &&
              m.trace_id === agent.trace_id &&
              findAncestors(m, tree.byKey).some((a) => a.span_id === agent.span_id) &&
              gate.timestamp <= m.start_timestamp,
          );
        const ok = isSiblingOk || hasRoutedModelAfterGate;
        results.push(
          ok
            ? makeResult(def, "pass", "Gate decide span ended before routed agent or model call started.", [gate.span_id, agent.span_id])
            : makeResult(def, "fail", "Gate decide span did not precede agent or routed in-agent model call.", [gate.span_id, agent.span_id]),
        );
        break;
      }

      case "decision-content": {
        if (isProviderErrorScenario(scenarioName)) {
          results.push(makeResult(def, "skipped", "Applies only to non-error decide spans (provider-error checked by provider-error-is-issue)."));
          break;
        }
        const decides = tree.spans.filter(isDecideSpan);
        if (decides.length === 0) {
          results.push(makeResult(def, "inconclusive", "No decide spans captured."));
          break;
        }
        const badIds: string[] = [];
        const reasons: string[] = [];
        for (const s of decides) {
          const err = validateDecisionSpan(s);
          if (err) {
            badIds.push(s.span_id);
            reasons.push(err);
          }
        }
        results.push(
          badIds.length === 0
            ? makeResult(def, "pass", "Decide spans parse to valid questions, answers, options, and confidence.", decides.map((s) => s.span_id))
            : makeResult(def, "fail", reasons.join("; "), badIds),
        );
        break;
      }

      case "judge-after-agent": {
        if (scenarioName === "out-of-scope" || isProviderErrorScenario(scenarioName)) {
          results.push(makeResult(def, "skipped", `No judge decide span expected in ${scenarioName}.`));
          break;
        }
        const decides = tree.spans.filter(isDecideSpan).sort((a, b) => a.start_timestamp - b.start_timestamp);
        const rootAgents = tree.spans
          .filter((s) => isAgentSpan(s) && !findAncestors(s, tree.byKey).some(isAgentSpan))
          .sort((a, b) => a.start_timestamp - b.start_timestamp);
        if (decides.length < 2 || rootAgents.length === 0) {
          results.push(makeResult(def, "fail", "Expected gate and judge decide spans around agent span."));
          break;
        }
        const judge = decides[decides.length - 1];
        const sameTraceRootAgents = rootAgents.filter((a) => a.trace_id === judge.trace_id);
        const agent = (sameTraceRootAgents.length > 0 ? sameTraceRootAgents : rootAgents).at(-1)!;
        const judgeConv = asNonEmptyString(judge.data["gen_ai.conversation.id"]);
        const agentConv = asNonEmptyString(agent.data["gen_ai.conversation.id"]);
        const ok =
          judge.trace_id === agent.trace_id &&
          judge.start_timestamp >= agent.timestamp &&
          judge.parent_span_id === agent.parent_span_id &&
          Boolean(judgeConv && agentConv && judgeConv === agentConv);
        results.push(
          ok
            ? makeResult(def, "pass", "Judge decide span started after agent ended with matching parent & conversation.", [judge.span_id, agent.span_id])
            : makeResult(def, "fail", "Judge decide span did not follow agent with matching parent & conversation.", [judge.span_id, agent.span_id]),
        );
        break;
      }

      case "out-of-scope-no-agent": {
        if (scenarioName !== "out-of-scope") {
          results.push(makeResult(def, "skipped", "Applies only to out-of-scope scenario."));
          break;
        }
        const decides = tree.spans.filter(isDecideSpan);
        const agents = tree.spans.filter(isAgentSpan);
        const ok =
          decides.length >= 1 &&
          decides.every((d) => !isErrorStatus(d)) &&
          agents.length === 0 &&
          capture.events.length === 0;
        results.push(
          ok
            ? makeResult(def, "pass", "Out-of-scope decide succeeded with no agent and no error events.", decides.map((d) => d.span_id))
            : makeResult(def, "fail", "Out-of-scope produced an agent span, error status, or error event."),
        );
        break;
      }

      // --- coding-factory ---
      case "conversation-is-ticket": {
        const aiSpans = tree.spans.filter(isAiSpan);
        const agents = tree.spans.filter(isAgentSpan);
        if (aiSpans.length === 0 || agents.length === 0) {
          results.push(makeResult(def, "inconclusive", "No coding-factory agent/AI spans captured."));
          break;
        }
        const convIds = new Set(
          aiSpans.map((s) => asNonEmptyString(s.data["gen_ai.conversation.id"])).filter((v): v is string => Boolean(v)),
        );
        const allHaveConv = aiSpans.every((s) => Boolean(asNonEmptyString(s.data["gen_ai.conversation.id"])));
        const hasDeliveryRoot = tree.turns.some((t) =>
          t.roots.some((r) => Boolean(asNonEmptyString(r.data["factory.delivery_id"]))),
        );
        const convId = convIds.size === 1 ? [...convIds][0] : undefined;
        const ticketShapeOk = convId ? validateCodingFactoryTicket(convId, tree.spans) : false;
        const ok = allHaveConv && convIds.size === 1 && ticketShapeOk && hasDeliveryRoot;
        results.push(
          ok
            ? makeResult(def, "pass", `All ${aiSpans.length} AI span(s) across ${tree.aiTraces.size} trace(s) share ticket conversation id "${convId}" with factory.delivery_id.`, aiSpans.map((s) => s.span_id))
            : makeResult(
                def,
                "fail",
                !hasDeliveryRoot
                  ? "Missing factory.delivery_id on turn roots."
                  : convIds.size !== 1 || !allHaveConv
                    ? `Expected 1 shared ticket conversation id on all AI spans, found ${convIds.size} (${[...convIds].join(", ")}).`
                    : `Conversation id "${convId}" does not match ticket key format or factory.ticket.`,
                aiSpans.map((s) => s.span_id),
              ),
        );
        break;
      }

      case "restart-no-repeat": {
        if (scenarioName !== "ticket-restart") {
          results.push(makeResult(def, "skipped", "Applies only to ticket-restart scenario."));
          break;
        }
        if (tree.turns.length === 0) {
          results.push(makeResult(def, "inconclusive", "No turns captured in ticket-restart."));
          break;
        }
        const fixerAgents = tree.spans.filter(
          (s) => isAgentSpan(s) && asNonEmptyString(s.data["gen_ai.agent.name"]) === "fixer" && !isErrorStatus(s),
        );
        const agentRuns = getTopAgentSpans(tree.spans, tree.byKey);
        const runsHaveDelivery = agentRuns.every((s) => Boolean(asNonEmptyString(s.data["factory.delivery_id"])));
        const writeCalls = ctx.recordedCalls.filter(
          (c) =>
            c.method !== "GET" &&
            c.method !== "HEAD" &&
            (c.upstream === "github" || c.upstream === "sentry"),
        );
        const failedWrites = writeCalls.filter((c) => c.status < 200 || c.status >= 300);
        const succeededWrites = writeCalls.filter((c) => c.status >= 200 && c.status < 300);
        const prCreateCount = succeededWrites.filter(
          (c) => c.upstream === "github" && c.method === "POST" && /\/pulls\/?$/.test(c.path),
        ).length;
        const pushWriteCount = succeededWrites.filter(
          (c) =>
            c.upstream === "github" &&
            c.method !== "DELETE" &&
            /\/git-receive-pack\b|\/git\/refs(?:\/|$)|\/contents\//.test(c.path),
        ).length;
        const sentryNoteCount = succeededWrites.filter(
          (c) =>
            c.upstream === "sentry" &&
            c.method === "POST" &&
            /\/(?:api\/0\/)?issues\/[^/]+\/(?:comments|notes)\/?$/.test(c.path),
        ).length;
        const roundKeys = new Set<string>();
        const commandKeys = new Set<string>();
        for (const sp of tree.spans) {
          const rawRound = sp.data["factory.round"];
          if ((typeof rawRound === "string" && rawRound.trim() !== "") || typeof rawRound === "number") {
            roundKeys.add(String(rawRound));
          }
          const rawCmd = sp.data["factory.command_id"];
          if ((typeof rawCmd === "string" && rawCmd.trim() !== "") || typeof rawCmd === "number") {
            commandKeys.add(String(rawCmd));
          }
        }
        const expectedRounds = roundKeys.size > 0 ? roundKeys.size : fixerAgents.length;
        const expectedCommands = commandKeys.size > 0 ? commandKeys.size : fixerAgents.length;
        const seenWrites = new Set<string>();
        let duplicateWrite = false;
        const isIdempotentWrite = (c: (typeof writeCalls)[number]): boolean =>
          c.method === "PUT" ||
          c.method === "DELETE" ||
          (c.upstream === "github" && /\/issues\/[^/]+\/assignees\/?$/.test(c.path));
        for (const wc of writeCalls) {
          if (isIdempotentWrite(wc)) continue;
          const key = `${wc.upstream}:${wc.method}:${wc.path}:${wc.rawBody}`;
          if (seenWrites.has(key)) duplicateWrite = true;
          seenWrites.add(key);
        }
        const hasExpectedWrites =
          failedWrites.length === 0 &&
          prCreateCount === 1 &&
          pushWriteCount === expectedRounds &&
          sentryNoteCount === expectedCommands;
        const ok =
          fixerAgents.length >= 1 &&
          tree.missingParentSpans.length === 0 &&
          runsHaveDelivery &&
          hasExpectedWrites &&
          !duplicateWrite;
        results.push(
          ok
            ? makeResult(
                def,
                "pass",
                `Restart completed fixer agent run with 1 PR, ${pushWriteCount} push(es) for ${expectedRounds} round(s), ${sentryNoteCount} Sentry note(s) for ${expectedCommands} command(s), and no duplicate writes.`,
                fixerAgents.map((s) => s.span_id),
              )
            : makeResult(
                def,
                "fail",
                fixerAgents.length === 0
                  ? "Restart run missing completed fixer invoke_agent span."
                  : failedWrites.length > 0
                    ? `Restart recorded ${failedWrites.length} failed emulator write(s).`
                    : !hasExpectedWrites
                      ? `Restart write mismatch (prCreate=${prCreateCount}/1, pushWrites=${pushWriteCount}/${expectedRounds}, sentryNotes=${sentryNoteCount}/${expectedCommands}).`
                      : duplicateWrite
                        ? "Restart repeated identical emulator write operations."
                        : "Restart run has broken parent links or missing factory.delivery_id.",
              ),
        );
        break;
      }

      case "stuck-not-error": {
        if (scenarioName !== "stuck" && scenarioName !== "decline") {
          results.push(makeResult(def, "skipped", "Applies only to stuck and decline scenarios."));
          break;
        }
        if (tree.spans.length === 0) {
          results.push(makeResult(def, "inconclusive", "No spans captured."));
          break;
        }
        const errSpans = tree.spans.filter(isErrorStatus);
        const ok = errSpans.length === 0 && capture.events.length === 0;
        results.push(
          ok
            ? makeResult(def, "pass", `No error spans or error events in ${scenarioName}.`)
            : makeResult(def, "fail", `Found ${errSpans.length} error span(s) and ${capture.events.length} error event(s) in ${scenarioName}.`, errSpans.map((s) => s.span_id)),
        );
        break;
      }

      default: {
        results.push(makeResult(def, "skipped", `No evaluator implemented for ${def.id}.`));
      }
    }
  }

  return results;
}
