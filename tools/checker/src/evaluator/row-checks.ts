import { normalizeCheckLevel, type ContractCheckDef } from "../contracts/schema.ts";
import type { CapturedSpan } from "../receiver/types.ts";
import { isModelInferenceCall } from "./request-rules.ts";
import {
  findAncestors,
  getOperationName,
  isAgentSpan,
  isAiSpan,
  isDbSpan,
  isDecideSpan,
  isErrorStatus,
  isHttpClientSpan,
  isModelCallSpan,
  isToolSpan,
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

  for (const upstream of Object.values(ctx.manifest.upstreams)) {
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
  ctx: EvaluationContext,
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

  if (spanOrigin && info.nonModelOrigins.has(spanOrigin)) {
    return false;
  }
  if (spanOrigin && info.modelOrigins.has(spanOrigin)) {
    return true;
  }
  if (findAncestors(span, ctx.tree.byKey).some(isModelCallSpan)) {
    return true;
  }
  if (serverAddr && info.remoteHosts.has(serverAddr) && serverAddr !== "api.acmepay.test") {
    return true;
  }

  const urlPathText = parsedSpanUrl ? `${parsedSpanUrl.pathname}${parsedSpanUrl.search}` : rawUrlText;
  if (urlPathText && MODEL_API_PATH_REGEX.test(urlPathText)) {
    return true;
  }
  return false;
}

function isRetrievalSpan(span: CapturedSpan): boolean {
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

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === "object" && !Array.isArray(val);
}

function unwrapEvaluationPayload(parsed: unknown): unknown {
  if (!Array.isArray(parsed) || parsed.length === 0) return parsed;
  const first = parsed[0];
  if (isPlainObject(first) && "role" in first && "content" in first) {
    const unwrapped: unknown[] = [];
    for (const msg of parsed) {
      if (!isPlainObject(msg) || !("content" in msg)) return undefined;
      const content = msg.content;
      const inner = typeof content === "string" ? parseJsonValue(content) : content;
      if (inner === undefined) return undefined;
      if (Array.isArray(inner)) unwrapped.push(...inner);
      else unwrapped.push(inner);
    }
    return unwrapped.length === 1 ? unwrapped[0] : unwrapped;
  }
  if (
    parsed.length === 1 &&
    isPlainObject(first) &&
    ("questions" in first || "answers" in first || "decisions" in first || "results" in first)
  ) {
    return first;
  }
  return parsed;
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
    if (isPlainObject(qField) && !("type" in qField && typeof qField.type === "string" && !("questions" in parsed))) {
      const entries = Object.entries(qField);
      if (entries.length === 0 || !entries.every(([, v]) => isPlainObject(v))) return undefined;
      return { kind: "keyed", map: qField as Record<string, Record<string, unknown>> };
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

function extractAnswersContainer(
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

  if (q.type === "noul") {
    if (ansRec && typeof ansRec.noul === "number") {
      if (!Number.isFinite(ansRec.noul) || ansRec.noul < 0 || ansRec.noul > 1) {
        return `${spanId}: noul probability "${ansRec.noul}" must be between 0 and 1`;
      }
      return undefined;
    }
    const boolOrNum = ansRec ? (ansRec.answer ?? ansRec.value ?? ansRec.result) : ans;
    if (typeof boolOrNum === "boolean") return undefined;
    if (typeof boolOrNum === "number" && Number.isFinite(boolOrNum) && boolOrNum >= 0 && boolOrNum <= 1) {
      return undefined;
    }
    return `${spanId}: question "${qLabel}" (noul) missing valid probability/boolean answer`;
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
  for (let i = 0; i < questions.list.length; i++) {
    const q = questions.list[i];
    const qKey = asNonEmptyString(q.id) ?? asNonEmptyString(q.key);
    const matchedByKey =
      qKey !== undefined
        ? answers.list.find(
            (a) => isPlainObject(a) && (asNonEmptyString(a.id) === qKey || asNonEmptyString(a.key) === qKey),
          )
        : undefined;
    const ans = matchedByKey ?? answers.list[i];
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
  return /^(?:[a-z0-9_.-]+:)?[A-Z][A-Z0-9_.-]*-\d+$|^(?:[a-z0-9_.-]+:)?[a-z0-9_.-]+\/[a-z0-9_.-]+#\d+$/i.test(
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
        const candidateAppSpans = turnSpans.filter(
          (s) =>
            isDbSpan(s) ||
            (isHttpClientSpan(s) && !isModelApiHttpSpan(s, ctx, upstreamInfo)),
        );
        if (candidateAppSpans.length === 0) {
          if (scenarioName === "provider-error") {
            results.push(makeResult(def, "skipped", "No tool app spans expected in provider-error."));
          } else {
            results.push(makeResult(def, "inconclusive", "No database or app HTTP spans captured inside AI turns."));
          }
          break;
        }
        const outsideTool = candidateAppSpans.filter(
          (s) => !findAncestors(s, tree.byKey).some(isToolSpan),
        );
        results.push(
          outsideTool.length === 0
            ? makeResult(def, "pass", `All ${candidateAppSpans.length} app DB/HTTP span(s) descend from execute_tool.`, candidateAppSpans.map((s) => s.span_id))
            : makeResult(def, "fail", `${outsideTool.length} app DB/HTTP span(s) are not under an execute_tool span.`, outsideTool.map((s) => s.span_id)),
        );
        break;
      }

      case "provider-error-is-issue": {
        if (scenarioName !== "provider-error") {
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
        if (manifest.framework === "board") {
          results.push(makeResult(def, "skipped", "Board workers run in separate processes (checked by cross-process-link)."));
          break;
        }
        const agents = tree.spans.filter(isAgentSpan);
        if (agents.length < 2) {
          results.push(makeResult(def, "inconclusive", "Fewer than 2 invoke_agent spans captured."));
          break;
        }
        const roots = agents.filter((a) => !findAncestors(a, tree.byKey).some(isAgentSpan));
        const subagents = agents.filter((a) => findAncestors(a, tree.byKey).some(isAgentSpan));
        results.push(
          roots.length >= 1 && subagents.length >= 1
            ? makeResult(def, "pass", `${subagents.length} subagent span(s) nested under orchestrator.`, subagents.map((s) => s.span_id))
            : makeResult(def, "fail", `Subagent spans are not nested under an orchestrator invoke_agent span.`, agents.map((s) => s.span_id)),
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
            const lastModelEnd = prevModelCalls.reduce(
              (max, m) => Math.max(max, m.timestamp),
              prev.start_timestamp,
            );
            if (curr.start_timestamp < lastModelEnd) ordered = false;
          }
        }
        if (checkedIds.length === 0) {
          results.push(makeResult(def, "skipped", "No sibling handoff agent spans."));
        } else {
          results.push(
            ordered
              ? makeResult(def, "pass", "Target agent starts after source agent's last model call.", checkedIds)
              : makeResult(def, "fail", "Target agent started before source agent's last model call.", checkedIds),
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
        if (manifest.framework !== "board") {
          results.push(makeResult(def, "skipped", "Applies only to the Board cell."));
          break;
        }
        const workers = tree.spans.filter((s) => isAgentSpan(s));
        const linked = workers.some(
          (w) => Boolean(w.parent_span_id) || (w.links && w.links.length > 0),
        );
        results.push(
          linked
            ? makeResult(def, "pass", "Worker span continues lead trace or links via span link.", workers.map((w) => w.span_id))
            : makeResult(def, "fail", "Worker span has neither lead parent nor span link.", workers.map((w) => w.span_id)),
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
        results.push(
          issues.length === 0
            ? makeResult(def, "pass", "Root, parent tree, and all recorded model calls delivered before exit.", tree.turns.flatMap((t) => t.roots.map((r) => r.span_id)))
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
        const embeds = tree.spans.filter(
          (s) => getOperationName(s) === "embeddings" || s.op === "gen_ai.embeddings",
        );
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
          (s) => isModelCallSpan(s) && getOperationName(s) !== "embeddings",
        );
        if (retrievals.length === 0 || answerCalls.length === 0) {
          results.push(makeResult(def, "inconclusive", "Missing retrieval or answer model-call spans."));
          break;
        }
        const ok = tree.turns.every((t) => {
          const r = t.spans.filter(isRetrievalSpan);
          const a = t.spans.filter((s) => isModelCallSpan(s) && getOperationName(s) !== "embeddings");
          if (r.length === 0 || a.length === 0) return true;
          const earliestRetEnd = Math.min(...r.map((x) => x.timestamp));
          const latestAnsStart = Math.max(...a.map((x) => x.start_timestamp));
          return earliestRetEnd <= latestAnsStart;
        });
        results.push(
          ok
            ? makeResult(def, "pass", "Retrieval span ends before answer model call starts.", [...retrievals, ...answerCalls].map((s) => s.span_id))
            : makeResult(def, "fail", "Answer model call started before retrieval ended."),
        );
        break;
      }

      // --- mcp ---
      case "client-tool-span": {
        const clientTools = tree.spans.filter(
          (s) => isToolSpan(s) && Boolean(asNonEmptyString(s.data["gen_ai.tool.name"])),
        );
        results.push(
          clientTools.length > 0
            ? makeResult(def, "pass", `${clientTools.length} client tool span(s) captured.`, clientTools.map((s) => s.span_id))
            : makeResult(def, "fail", "No client-side execute_tool span with gen_ai.tool.name."),
        );
        break;
      }

      case "server-in-client-trace": {
        const mcpServers = tree.spans.filter((s) => s.op === "mcp.server");
        if (mcpServers.length === 0) {
          results.push(makeResult(def, "fail", "No mcp.server spans captured."));
          break;
        }
        const inClientTrace = mcpServers.every((s) =>
          tree.turns.some((t) => t.traceIds.has(s.trace_id)),
        );
        results.push(
          inClientTrace
            ? makeResult(def, "pass", "mcp.server spans joined client trace.", mcpServers.map((s) => s.span_id))
            : makeResult(def, "fail", "mcp.server span is not in client trace.", mcpServers.map((s) => s.span_id)),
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
            s.op === "mcp.server" &&
            isErrorStatus(s) &&
            s.data["error.type"] === "tool_error",
        );
        results.push(
          mcpError.length > 0
            ? makeResult(def, "pass", "mcp.server span has error status and error.type='tool_error'.", mcpError.map((s) => s.span_id))
            : makeResult(def, "fail", "Expected mcp.server span with error status and error.type='tool_error'."),
        );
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
        if (scenarioName === "out-of-scope") {
          results.push(makeResult(def, "skipped", "No agent runs in out-of-scope."));
          break;
        }
        const decides = tree.spans.filter(isDecideSpan).sort((a, b) => a.start_timestamp - b.start_timestamp);
        const agents = tree.spans.filter(isAgentSpan).sort((a, b) => a.start_timestamp - b.start_timestamp);
        if (decides.length === 0 || agents.length === 0) {
          results.push(makeResult(def, "inconclusive", "Missing decide or agent span."));
          break;
        }
        const gate = decides[0];
        const agent = agents[0];
        const ok = gate.timestamp <= agent.start_timestamp;
        results.push(
          ok
            ? makeResult(def, "pass", "Gate decide span ended before agent started.", [gate.span_id, agent.span_id])
            : makeResult(def, "fail", "Gate decide span did not end before agent started.", [gate.span_id, agent.span_id]),
        );
        break;
      }

      case "decision-content": {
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
        if (scenarioName === "out-of-scope" || scenarioName === "provider-error") {
          results.push(makeResult(def, "skipped", `No judge decide span expected in ${scenarioName}.`));
          break;
        }
        const decides = tree.spans.filter(isDecideSpan).sort((a, b) => a.start_timestamp - b.start_timestamp);
        const agents = tree.spans.filter(isAgentSpan).sort((a, b) => a.start_timestamp - b.start_timestamp);
        if (decides.length < 2 || agents.length === 0) {
          results.push(makeResult(def, "fail", "Expected gate and judge decide spans around agent span."));
          break;
        }
        const judge = decides[decides.length - 1];
        const agent = agents[agents.length - 1];
        const ok =
          judge.start_timestamp >= agent.timestamp &&
          judge.parent_span_id === agent.parent_span_id &&
          judge.data["gen_ai.conversation.id"] === agent.data["gen_ai.conversation.id"];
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
        const rootsHaveDelivery = tree.turns.every(
          (t) => t.roots.length > 0 && t.roots.every((r) => Boolean(asNonEmptyString(r.data["factory.delivery_id"]))),
        );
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
        for (const wc of writeCalls) {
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
          rootsHaveDelivery &&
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
