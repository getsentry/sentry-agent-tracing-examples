import { loadConventions } from "../conventions/load.ts";
import type { ContractCheckDef } from "../contracts/schema.ts";
import { normalizeCheckLevel } from "../contracts/schema.ts";
import type { CapturedSpan } from "../receiver/types.ts";
import {
  findAncestors,
  getOperationName,
  isAgentSpan,
  isAiSpan,
  isDecideSpan,
  isEmbeddingsSpan,
  isErrorStatus,
  isModelCallSpan,
  isToolSpan,
  nearestAncestor,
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

function asNumber(val: unknown): number | undefined {
  return typeof val === "number" && Number.isFinite(val) ? val : undefined;
}

function parseJsonMaybe(val: unknown): unknown {
  if (typeof val !== "string") return val;
  try {
    return JSON.parse(val);
  } catch {
    return undefined;
  }
}

export function hasUserRoleMessage(raw: unknown, shape: "sdk" | "hosted"): boolean {
  let parsed = parseJsonMaybe(raw);
  if (shape === "hosted" && parsed && typeof parsed === "object" && "messages" in parsed) {
    parsed = parseJsonMaybe(parsed.messages);
  }
  if (!Array.isArray(parsed)) return false;
  return parsed.some(
    (msg) =>
      Boolean(msg) &&
      typeof msg === "object" &&
      (msg as Record<string, unknown>).role === "user",
  );
}

function isContentTurnedOffInScenario(ctx: EvaluationContext): boolean {
  return ctx.manifest.privacy.some(
    (p) =>
      p.off === ctx.scenarioName &&
      p.pattern !== "secrets-in-mcp-arguments" &&
      p.pattern !== "pii-redaction" &&
      p.pattern !== "redact-retrieved-records",
  );
}

function directAgentModelDescendants(
  agentSpan: CapturedSpan,
  allSpans: CapturedSpan[],
  byKey: Map<string, CapturedSpan>,
): CapturedSpan[] {
  const agentKey = spanKey(agentSpan.trace_id, agentSpan.span_id);
  const result: CapturedSpan[] = [];
  for (const s of allSpans) {
    if (!isModelCallSpan(s) || s.trace_id !== agentSpan.trace_id) continue;
    const ownerAgent = nearestAncestor(s, byKey, isAgentSpan);
    if (ownerAgent && spanKey(ownerAgent.trace_id, ownerAgent.span_id) === agentKey) {
      result.push(s);
    }
  }
  return result;
}

function matchesDeprecatedPattern(attrKey: string, patternKey: string): boolean {
  if (attrKey === patternKey) return true;
  if (!patternKey.includes("<key>")) return false;
  const escaped = patternKey
    .split("<key>")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("[^.]+");
  return new RegExp(`^${escaped}$`).test(attrKey);
}

function extractOrchestratorConversationIds(
  spans: CapturedSpan[],
  byKey: Map<string, CapturedSpan>,
): string[] {
  const ids = new Set<string>();
  for (const s of spans) {
    if (!isAiSpan(s)) continue;
    const parentAgent = nearestAncestor(s, byKey, isAgentSpan);
    if (parentAgent && (isAgentSpan(s) || findAncestors(parentAgent, byKey).some(isAgentSpan))) {
      continue;
    }
    const conv = asNonEmptyString(s.data["gen_ai.conversation.id"]);
    if (conv) ids.add(conv);
  }
  return [...ids];
}

export function evaluateSharedChecks(
  defs: ContractCheckDef[],
  ctx: EvaluationContext,
): CheckResult[] {
  const { tree, manifest, scenarioName, capture } = ctx;
  const spans = tree.spans;
  const aiSpans = spans.filter(isAiSpan);
  const modelCallSpans = spans.filter(isModelCallSpan);
  const agentSpans = spans.filter(isAgentSpan);
  const toolSpans = spans.filter(isToolSpan);
  const conventions = loadConventions();

  const results: CheckResult[] = [];

  for (const def of defs) {
    switch (def.id) {
      case "ai-spans-have-operation": {
        if (aiSpans.length === 0) {
          results.push(makeResult(def, "inconclusive", "No AI spans captured."));
          break;
        }
        const bad = aiSpans.filter((s) => !getOperationName(s));
        results.push(
          bad.length === 0
            ? makeResult(def, "pass", `${aiSpans.length} AI spans have gen_ai.operation.name.`, aiSpans.map((s) => s.span_id))
            : makeResult(def, "fail", `${bad.length} AI span(s) missing gen_ai.operation.name.`, bad.map((s) => s.span_id)),
        );
        break;
      }

      case "model-calls-complete": {
        if (modelCallSpans.length === 0) {
          results.push(makeResult(def, "inconclusive", "No model-call spans captured."));
          break;
        }
        const bad: string[] = [];
        const reasons: string[] = [];
        for (const s of modelCallSpans) {
          const missing: string[] = [];
          if (!asNonEmptyString(s.data["gen_ai.provider.name"])) missing.push("gen_ai.provider.name");
          if (!asNonEmptyString(s.data["gen_ai.request.model"])) missing.push("gen_ai.request.model");
          if (!isErrorStatus(s)) {
            if (!asNonEmptyString(s.data["gen_ai.response.model"])) missing.push("gen_ai.response.model");
            const inTok = asNumber(s.data["gen_ai.usage.input_tokens"]);
            if (inTok === undefined || inTok <= 0) missing.push("gen_ai.usage.input_tokens>0");
            if (!isEmbeddingsSpan(s)) {
              const outTok = asNumber(s.data["gen_ai.usage.output_tokens"]);
              if (outTok === undefined || outTok <= 0) missing.push("gen_ai.usage.output_tokens>0");
            }
          }
          if (missing.length > 0) {
            bad.push(s.span_id);
            reasons.push(`${s.span_id}: missing ${missing.join(", ")}`);
          }
        }
        results.push(
          bad.length === 0
            ? makeResult(def, "pass", `${modelCallSpans.length} model-call spans complete.`, modelCallSpans.map((s) => s.span_id))
            : makeResult(def, "fail", reasons.join("; "), bad),
        );
        break;
      }

      case "token-math": {
        const tokenSpans = [...modelCallSpans, ...agentSpans].filter(
          (s) =>
            asNumber(s.data["gen_ai.usage.input_tokens"]) !== undefined ||
            asNumber(s.data["gen_ai.usage.output_tokens"]) !== undefined ||
            asNumber(s.data["gen_ai.usage.total_tokens"]) !== undefined,
        );
        if (tokenSpans.length === 0) {
          if (modelCallSpans.length > 0 && modelCallSpans.every(isErrorStatus)) {
            results.push(makeResult(def, "skipped", "All model-call spans failed; token math skipped."));
          } else {
            results.push(makeResult(def, "inconclusive", "No spans with token usage fields."));
          }
          break;
        }
        const bad: string[] = [];
        const issues: string[] = [];
        for (const s of tokenSpans) {
          const inp = asNumber(s.data["gen_ai.usage.input_tokens"]);
          const out = asNumber(s.data["gen_ai.usage.output_tokens"]);
          const cacheRead = asNumber(s.data["gen_ai.usage.cache_read.input_tokens"]);
          const reasoning = asNumber(s.data["gen_ai.usage.reasoning.output_tokens"]);
          const total = asNumber(s.data["gen_ai.usage.total_tokens"]);
          if (cacheRead !== undefined && inp !== undefined && cacheRead > inp) {
            bad.push(s.span_id);
            issues.push(`${s.span_id}: cache_read (${cacheRead}) > input (${inp})`);
          }
          if (reasoning !== undefined && out !== undefined && reasoning > out) {
            bad.push(s.span_id);
            issues.push(`${s.span_id}: reasoning (${reasoning}) > output (${out})`);
          }
          const effectiveOut = out ?? (isEmbeddingsSpan(s) ? 0 : undefined);
          if (
            total !== undefined &&
            inp !== undefined &&
            effectiveOut !== undefined &&
            total !== inp + effectiveOut
          ) {
            bad.push(s.span_id);
            issues.push(
              out !== undefined
                ? `${s.span_id}: total (${total}) != input (${inp}) + output (${out})`
                : `${s.span_id}: total (${total}) != input (${inp}) for embeddings`,
            );
          }
        }
        results.push(
          bad.length === 0
            ? makeResult(def, "pass", `Token math holds on ${tokenSpans.length} span(s).`, tokenSpans.map((s) => s.span_id))
            : makeResult(def, "fail", issues.join("; "), bad),
        );
        break;
      }

      case "one-span-per-model-call": {
        if (modelCallSpans.length === 0) {
          results.push(makeResult(def, "inconclusive", "No model-call spans captured."));
          break;
        }
        const nested = modelCallSpans.filter((s) =>
          findAncestors(s, tree.byKey).some(isModelCallSpan),
        );
        results.push(
          nested.length === 0
            ? makeResult(def, "pass", `All ${modelCallSpans.length} model-call spans have no model-call ancestor.`, modelCallSpans.map((s) => s.span_id))
            : makeResult(def, "fail", `${nested.length} nested model-call span(s) detected (double counting).`, nested.map((s) => s.span_id)),
        );
        break;
      }

      case "agent-usage-adds-up": {
        const agentsWithUsage = agentSpans.filter(
          (s) =>
            asNumber(s.data["gen_ai.usage.input_tokens"]) !== undefined ||
            asNumber(s.data["gen_ai.usage.output_tokens"]) !== undefined,
        );
        if (agentsWithUsage.length === 0) {
          results.push(makeResult(def, "skipped", "No agent span carries token usage."));
          break;
        }
        const bad: string[] = [];
        const issues: string[] = [];
        for (const agent of agentsWithUsage) {
          const children = directAgentModelDescendants(agent, spans, tree.byKey);
          const sumIn = children.reduce(
            (sum, c) => sum + (asNumber(c.data["gen_ai.usage.input_tokens"]) ?? 0),
            0,
          );
          const sumOut = children.reduce(
            (sum, c) => sum + (asNumber(c.data["gen_ai.usage.output_tokens"]) ?? 0),
            0,
          );
          const agentIn = asNumber(agent.data["gen_ai.usage.input_tokens"]) ?? 0;
          const agentOut = asNumber(agent.data["gen_ai.usage.output_tokens"]) ?? 0;
          if (agentIn !== sumIn || agentOut !== sumOut) {
            bad.push(agent.span_id);
            issues.push(
              `${agent.span_id}: agent (${agentIn}/${agentOut}) != sum of ${children.length} model calls (${sumIn}/${sumOut})`,
            );
          }
        }
        results.push(
          bad.length === 0
            ? makeResult(def, "pass", `Agent usage equals child model calls on ${agentsWithUsage.length} span(s).`, agentsWithUsage.map((s) => s.span_id))
            : makeResult(def, "fail", issues.join("; "), bad),
        );
        break;
      }

      case "agents-named": {
        if (agentSpans.length === 0) {
          if (
            scenarioName === "out-of-scope" ||
            (manifest.row === "classifier" && isProviderErrorScenario(scenarioName))
          ) {
            results.push(makeResult(def, "skipped", `No invoke_agent spans expected in ${scenarioName}.`));
          } else {
            results.push(makeResult(def, "inconclusive", "No invoke_agent spans captured."));
          }
          break;
        }
        const allowed = new Set(manifest.agents);
        const bad: string[] = [];
        const reasons: string[] = [];
        for (const s of agentSpans) {
          const name = asNonEmptyString(s.data["gen_ai.agent.name"]);
          if (!name) {
            bad.push(s.span_id);
            reasons.push(`${s.span_id}: missing gen_ai.agent.name`);
          } else if (!allowed.has(name)) {
            bad.push(s.span_id);
            reasons.push(`${s.span_id}: agent "${name}" not listed in example.yaml agents`);
          }
        }
        results.push(
          bad.length === 0
            ? makeResult(def, "pass", `All ${agentSpans.length} agent span(s) carry declared gen_ai.agent.name.`, agentSpans.map((s) => s.span_id))
            : makeResult(def, "fail", reasons.join("; "), bad),
        );
        break;
      }

      case "agent-name-on-children": {
        const childrenWithAgent = [...modelCallSpans, ...toolSpans]
          .map((s) => ({ span: s, agent: nearestAncestor(s, tree.byKey, isAgentSpan) }))
          .filter((pair): pair is { span: CapturedSpan; agent: CapturedSpan } => Boolean(pair.agent));
        if (childrenWithAgent.length === 0) {
          if (
            scenarioName === "out-of-scope" ||
            (manifest.row === "classifier" && isProviderErrorScenario(scenarioName))
          ) {
            results.push(makeResult(def, "skipped", `No agent children expected in ${scenarioName}.`));
          } else {
            results.push(makeResult(def, "inconclusive", "No model-call or tool spans under an invoke_agent ancestor."));
          }
          break;
        }
        const bad: string[] = [];
        const reasons: string[] = [];
        const missing = new Set<string>();
        for (const { span, agent } of childrenWithAgent) {
          const parentName = asNonEmptyString(agent.data["gen_ai.agent.name"]);
          const childName = asNonEmptyString(span.data["gen_ai.agent.name"]);
          if (!parentName || !childName || childName !== parentName) {
            bad.push(span.span_id);
            reasons.push(
              `${span.span_id}: child gen_ai.agent.name=${childName ?? "(missing)"} vs ancestor ${parentName ?? "(missing)"}`,
            );
            if (!parentName) missing.add("ancestor gen_ai.agent.name");
            else if (!childName) missing.add("gen_ai.agent.name");
            else missing.add("matching gen_ai.agent.name");
          }
        }
        results.push(
          bad.length === 0
            ? makeResult(def, "pass", `${childrenWithAgent.length} child span(s) match ancestor gen_ai.agent.name.`, childrenWithAgent.map((p) => p.span.span_id))
            : { ...makeResult(def, "fail", reasons.join("; "), bad), missing: [...missing] },
        );
        break;
      }

      case "tools-under-agent": {
        if (toolSpans.length === 0) {
          if (isProviderErrorScenario(scenarioName) || scenarioName === "out-of-scope") {
            results.push(makeResult(def, "skipped", `No tool spans expected in ${scenarioName}.`));
          } else if (manifest.row === "mcp") {
            results.push(makeResult(def, "skipped", "MCP client has no tool span; checked by client-tool-span."));
          } else {
            results.push(makeResult(def, "inconclusive", "No execute_tool spans captured."));
          }
          break;
        }
        const bad: string[] = [];
        const reasons: string[] = [];
        for (const s of toolSpans) {
          const toolName = asNonEmptyString(s.data["gen_ai.tool.name"]);
          const hasAgentAncestor = findAncestors(s, tree.byKey).some(isAgentSpan);
          if (!toolName || !hasAgentAncestor) {
            bad.push(s.span_id);
            reasons.push(
              `${s.span_id}: ${!toolName ? "missing gen_ai.tool.name" : ""}${!toolName && !hasAgentAncestor ? " & " : ""}${!hasAgentAncestor ? "no invoke_agent ancestor" : ""}`,
            );
          }
        }
        results.push(
          bad.length === 0
            ? makeResult(def, "pass", `All ${toolSpans.length} tool span(s) have gen_ai.tool.name under invoke_agent.`, toolSpans.map((s) => s.span_id))
            : makeResult(def, "fail", reasons.join("; "), bad),
        );
        break;
      }

      case "failed-tool-is-error": {
        if (scenarioName !== "tool-failure") {
          results.push(makeResult(def, "skipped", "Applies only to tool-failure scenario."));
          break;
        }
        if (manifest.row === "mcp" && toolSpans.length === 0) {
          results.push(makeResult(def, "skipped", "MCP client has no tool span; checked by mcp-tool-error."));
          break;
        }
        if (toolSpans.length === 0) {
          results.push({
            ...makeResult(def, "fail", "Expected at least one execute_tool span in tool-failure, got 0."),
            missing: ["execute_tool span"],
          });
          break;
        }
        const errored = toolSpans.filter((s) => isErrorStatus(s));
        if (errored.length === 0) {
          results.push({
            ...makeResult(def, "fail", "No execute_tool span has error status in tool-failure.", toolSpans.map((s) => s.span_id)),
            missing: ["error status"],
          });
          break;
        }
        const missingErrType = errored.filter((s) => !asNonEmptyString(s.data["error.type"]));
        results.push(
          missingErrType.length === 0
            ? makeResult(def, "pass", `Failed tool span carries error status and error.type.`, errored.map((s) => s.span_id))
            : {
                ...makeResult(def, "fail", `Failed tool span missing error.type.`, missingErrType.map((s) => s.span_id)),
                missing: ["error.type"],
              },
        );
        break;
      }

      case "conversation-on-ai-spans": {
        if (aiSpans.length === 0) {
          results.push(makeResult(def, "inconclusive", "No AI spans captured."));
          break;
        }
        const bad = aiSpans.filter((s) => !asNonEmptyString(s.data["gen_ai.conversation.id"]));
        results.push(
          bad.length === 0
            ? makeResult(def, "pass", `All ${aiSpans.length} AI span(s) carry gen_ai.conversation.id.`, aiSpans.map((s) => s.span_id))
            : makeResult(def, "fail", `${bad.length} AI span(s) missing gen_ai.conversation.id.`, bad.map((s) => s.span_id)),
        );
        break;
      }

      case "conversation-boundary": {
        if (tree.turns.length === 0) {
          results.push(makeResult(def, "inconclusive", "No AI turns captured."));
          break;
        }
        const perTurnIds: string[] = [];
        const turnIdSets: Array<Set<string>> = [];
        const issues: string[] = [];
        const spanIds: string[] = [];
        const missing = new Set<string>();
        for (let i = 0; i < tree.turns.length; i++) {
          const turn = tree.turns[i];
          const aiSpans = turn.spans.filter(isAiSpan).sort((a, b) => a.start_timestamp - b.start_timestamp);
          const idOf = (s: CapturedSpan) => asNonEmptyString(s.data["gen_ai.conversation.id"]);
          const ids =
            manifest.row === "multi-agent"
              ? extractOrchestratorConversationIds(turn.spans, tree.byKey)
              : [...new Set(aiSpans.map(idOf).filter((v): v is string => Boolean(v)))];
          turnIdSets.push(new Set(ids));
          if (ids.length === 0) {
            issues.push(`turn ${i + 1} has no gen_ai.conversation.id`);
            missing.add("gen_ai.conversation.id");
          } else if (ids.length > 1 && manifest.row !== "multi-agent") {
            // The one split allowed: a delegated agent span (an agent span under another one)
            // starts its own id, and every AI span under it keeps that id. Every other AI span
            // keeps the turn's id.
            const delegatedOwner = (s: CapturedSpan) =>
              [s, ...findAncestors(s, tree.byKey)].find(
                (a) => isAgentSpan(a) && findAncestors(a, tree.byKey).some(isAgentSpan),
              );
            const turnId = aiSpans.filter((s) => !delegatedOwner(s)).map(idOf).find(Boolean) ?? ids[0];
            const strays = aiSpans.filter((s) => {
              const id = idOf(s);
              const owner = delegatedOwner(s);
              return id !== undefined && id !== (owner ? idOf(owner) : turnId);
            });
            // A delegated agent either keeps its parent's id or starts one that no AI span
            // outside its own subtree uses, so two subagents never share a conversation.
            for (const agent of aiSpans.filter((s) => isAgentSpan(s) && findAncestors(s, tree.byKey).some(isAgentSpan))) {
              const id = idOf(agent);
              const parentAgent = findAncestors(agent, tree.byKey).find(isAgentSpan)!;
              const parentOwner = delegatedOwner(parentAgent);
              const parentId = parentOwner ? idOf(parentOwner) : turnId;
              if (id === undefined || id === parentId) continue;
              const outside = aiSpans.filter(
                (s) => s !== agent && idOf(s) === id && !findAncestors(s, tree.byKey).includes(agent),
              );
              if (outside.length > 0) strays.push(agent);
            }
            if (strays.length > 0) {
              issues.push(
                `turn ${i + 1}: ${strays.length} AI span(s) leave the conversation of their agent (${strays.map((s) => s.span_id).join(", ")})`,
              );
              missing.add("conversation id of the owning agent");
            } else {
              issues.push(`turn ${i + 1} has one conversation id per delegated agent (${ids.join(", ")})`);
              missing.add("one conversation id per turn");
            }
            perTurnIds.push(turnId);
          } else {
            if (ids.length > 1) {
              issues.push(`turn ${i + 1} has multiple conversation ids (${ids.join(", ")})`);
              missing.add("one conversation id per turn");
            }
            perTurnIds.push(ids[0]);
          }
          spanIds.push(...turn.spans.filter(isAiSpan).map((s) => s.span_id));
        }
        if (missing.has("gen_ai.conversation.id")) {
          results.push({ ...makeResult(def, "fail", issues.join("; "), spanIds), missing: [...missing] });
          break;
        }

        let boundaryOk = true;
        let detail = "";
        if (
          manifest.row === "chat" ||
          manifest.row === "rag" ||
          manifest.row === "channel-bot" ||
          manifest.row === "classifier"
        ) {
          if (scenarioName === "two-turns" || scenarioName === "thread") {
            if (perTurnIds.length < 3) {
              boundaryOk = false;
              detail = `Expected 3 turns, got ${perTurnIds.length}`;
            } else if (perTurnIds[0] !== perTurnIds[1]) {
              boundaryOk = false;
              detail = `Turn 1 (${perTurnIds[0]}) and turn 2 (${perTurnIds[1]}) must share gen_ai.conversation.id`;
            } else if (perTurnIds[2] === perTurnIds[0]) {
              boundaryOk = false;
              detail = `Turn 3 (${perTurnIds[2]}) must differ from turns 1-2`;
            } else {
              detail = `Turns 1-2 share ${perTurnIds[0]}; turn 3 has ${perTurnIds[2]}.`;
            }
          } else {
            detail = `Conversation ids verified across ${perTurnIds.length} turn(s).`;
          }
        } else if (manifest.row === "background") {
          const shared = turnIdSets.flatMap((ids, i) =>
            [...ids].filter((id) => turnIdSets.some((other, j) => j !== i && other.has(id))),
          );
          if (shared.length > 0) {
            boundaryOk = false;
            detail = `Conversation id(s) used in more than one background run: ${[...new Set(shared)].join(", ")}`;
          } else {
            detail = `${perTurnIds.length} background run(s) have distinct conversation ids.`;
          }
        } else {
          detail = `Conversation boundary holds across ${perTurnIds.length} turn(s).`;
        }
        if (!boundaryOk) missing.add("conversation boundary");
        results.push(
          missing.size === 0
            ? makeResult(def, "pass", detail, spanIds)
            : { ...makeResult(def, "fail", [...issues, ...(boundaryOk ? [] : [detail])].join("; "), spanIds), missing: [...missing] },
        );
        break;
      }

      case "transcript-has-user-message": {
        if (isContentTurnedOffInScenario(ctx)) {
          results.push(makeResult(def, "skipped", "Content capture is turned off by privacy pattern."));
          break;
        }
        const chatLikeSpans = modelCallSpans.filter((s) => {
          const op = getOperationName(s);
          return op === "chat" || op === "generate_content" || op === "text_completion";
        });
        if (chatLikeSpans.length === 0) {
          if (modelCallSpans.some(isDecideSpan)) {
            results.push(makeResult(def, "skipped", "Only decide spans captured; checked by decision-content."));
          } else {
            results.push(makeResult(def, "inconclusive", "No chat/generate_content/text_completion spans captured."));
          }
          break;
        }

        const firstByConv = new Map<string, CapturedSpan>();
        for (const s of [...chatLikeSpans].sort((a, b) => a.start_timestamp - b.start_timestamp)) {
          const key = asNonEmptyString(s.data["gen_ai.conversation.id"]) ?? s.trace_id;
          if (!firstByConv.has(key)) firstByConv.set(key, s);
        }

        const bad: string[] = [];
        const checkedIds: string[] = [];
        for (const first of firstByConv.values()) {
          checkedIds.push(first.span_id);
          if (!hasUserRoleMessage(first.data["gen_ai.input.messages"], "sdk")) {
            bad.push(first.span_id);
          }
        }
        results.push(
          bad.length === 0
            ? makeResult(def, "pass", `First call in all ${firstByConv.size} conversation(s) sent a gen_ai.input.messages array with a user role.`, checkedIds)
            : makeResult(def, "fail", `First call in ${bad.length} conversation(s) did not send a gen_ai.input.messages array with a user role.`, bad),
        );
        break;
      }

      case "turn-is-one-trace": {
        if (tree.spans.length === 0) {
          results.push(makeResult(def, "inconclusive", "No spans captured."));
          break;
        }
        const scenarioSpec = manifest.scenarios[scenarioName];
        const expectedTurns = scenarioSpec?.turns ?? 1;
        const issues: string[] = [];
        const rootIds: string[] = [];

        // Each Board worker runs its own CLI turn. A continued trace shares the
        // lead's root, while a worker connected by a link already has its own.
        const continuedWorkers = new Set<CapturedSpan>();
        if (manifest.framework === "board") {
          for (const agent of agentSpans) {
            const cli = nearestAncestor(agent, tree.byKey, (span) => span.op === "cli");
            if (cli && nearestAncestor(cli, tree.byKey, isAgentSpan)) continuedWorkers.add(cli);
          }
        }
        const actualTurns = tree.turns.length + continuedWorkers.size;
        if (actualTurns !== expectedTurns) {
          issues.push(`expected ${expectedTurns} turn(s), got ${actualTurns}`);
        }

        for (let i = 0; i < tree.turns.length; i++) {
          const turn = tree.turns[i];
          if (manifest.row === "coding-factory") {
            const webhookRoots = turn.roots.filter(
              (r) => r.op.startsWith("http.server") || r.op === "webhook",
            );
            const agentRoots = turn.roots.filter((r) => isAgentSpan(r));
            if (webhookRoots.length !== 1) {
              issues.push(`turn ${i + 1}: expected 1 webhook root, got ${webhookRoots.length}`);
            }
            if (agentRoots.length < 1) {
              issues.push(`turn ${i + 1}: expected at least 1 joined invoke_agent root`);
            }
            if (turn.traceIds.size < 2) {
              issues.push(
                `turn ${i + 1}: expected multi-trace delivery join (>= 2 traces), got ${turn.traceIds.size}`,
              );
            }
            const deliveryIds = new Set<string>();
            const rootsByTrace = new Map<string, CapturedSpan[]>();
            for (const r of turn.roots) {
              rootIds.push(r.span_id);
              const list = rootsByTrace.get(r.trace_id) ?? [];
              list.push(r);
              rootsByTrace.set(r.trace_id, list);
              const deliv = asNonEmptyString(r.data["factory.delivery_id"]);
              if (!deliv) {
                issues.push(`turn ${i + 1}: root ${r.span_id} (${r.op}) missing factory.delivery_id`);
              } else {
                deliveryIds.add(deliv);
              }
              if (!webhookRoots.includes(r) && !agentRoots.includes(r)) {
                issues.push(`turn ${i + 1}: unexpected root op "${r.op}"`);
              }
            }
            for (const tid of turn.traceIds) {
              const traceRoots = rootsByTrace.get(tid) ?? [];
              if (traceRoots.length !== 1) {
                issues.push(
                  `turn ${i + 1}: trace ${tid} expected 1 root span, got ${traceRoots.length}`,
                );
              }
            }
            if (deliveryIds.size > 1) {
              issues.push(
                `turn ${i + 1}: mismatched factory.delivery_id across roots (${[...deliveryIds].join(", ")})`,
              );
            }
            continue;
          }

          if (turn.traceIds.size !== 1) {
            issues.push(`turn ${i + 1}: expected 1 trace, got ${turn.traceIds.size}`);
          }
          if (turn.roots.length !== 1) {
            issues.push(`turn ${i + 1}: expected 1 root span, got ${turn.roots.length}`);
            continue;
          }
          const root = turn.roots[0];
          rootIds.push(root.span_id);
          const expectsHttp = manifest.entry === "http" || manifest.entry === "webhook";
          if (expectsHttp) {
            const isHttp = root.op.startsWith("http.server");
            const isBrowserRootWithHttp =
              (root.op === "pageload" || root.op === "navigation") &&
              turn.spans.some((s) => s.op.startsWith("http.server"));
            if (!isHttp && !isBrowserRootWithHttp) {
              issues.push(`turn ${i + 1}: root op "${root.op}" is not http.server`);
            }
          } else if (root.op.startsWith("http.server")) {
            issues.push(`turn ${i + 1}: root op must not be http.server for entry "${manifest.entry}"`);
          }
        }

        results.push(
          issues.length === 0
            ? makeResult(def, "pass", `${actualTurns} turn(s) match entry "${manifest.entry}".`, rootIds)
            : makeResult(def, "fail", issues.join("; "), rootIds),
        );
        break;
      }

      case "errors-in-turn-trace": {
        if (capture.events.length === 0) {
          results.push(makeResult(def, "skipped", "No error events captured."));
          break;
        }
        const turnTraceIds = new Set<string>();
        for (const t of tree.turns) {
          for (const tid of t.traceIds) turnTraceIds.add(tid);
        }
        const badEvents = capture.events.filter(
          (e) => !e.trace_id || !turnTraceIds.has(e.trace_id),
        );
        results.push(
          badEvents.length === 0
            ? makeResult(def, "pass", `All ${capture.events.length} error event(s) carry a turn trace_id.`, capture.events.map((e) => e.span_id ?? e.trace_id ?? "event"))
            : makeResult(
                def,
                "fail",
                `${badEvents.length} error event(s) missing or mismatched trace_id.`,
                badEvents.map((e) => e.event_id ?? "event"),
              ),
        );
        break;
      }

      case "errors-carry-conversation": {
        if (capture.events.length === 0) {
          results.push(makeResult(def, "skipped", "No error events captured."));
          break;
        }
        const missing: string[] = [];
        for (const event of capture.events) {
          const turn = tree.turns.find((t) => event.trace_id && t.traceIds.has(event.trace_id));
          const turnConv = turn
            ? turn.spans
                .filter(isAiSpan)
                .map((s) => asNonEmptyString(s.data["gen_ai.conversation.id"]))
                .find(Boolean)
            : undefined;
          const eventConv = asNonEmptyString(event.tags["gen_ai.conversation.id"]);
          if (!eventConv || (turnConv && eventConv !== turnConv)) {
            missing.push(event.event_id ?? "event");
          }
        }
        results.push(
          missing.length === 0
            ? makeResult(def, "pass", `All ${capture.events.length} error event(s) carry gen_ai.conversation.id tag.`)
            : makeResult(def, "fail", `${missing.length} error event(s) missing or mismatched gen_ai.conversation.id tag.`),
        );
        break;
      }

      case "logs-delivered": {
        if (!isProviderErrorScenario(scenarioName) || capture.events.length === 0) {
          results.push(makeResult(def, "skipped", "Applies only to a provider-error scenario that captured an error."));
          break;
        }
        results.push(
          capture.logs.length > 0
            ? makeResult(def, "pass", `${capture.logs.length} log(s) delivered.`)
            : makeResult(def, "fail", "The model call failed and an error was captured, but no log was delivered."),
        );
        break;
      }

      case "logs-carry-conversation": {
        if (capture.logs.length === 0) {
          results.push(makeResult(def, "skipped", "No logs captured."));
          break;
        }
        const missing: string[] = [];
        for (const log of capture.logs) {
          const turn = tree.turns.find((t) => log.trace_id && t.traceIds.has(log.trace_id));
          const turnConv = turn
            ? turn.spans
                .filter(isAiSpan)
                .map((s) => asNonEmptyString(s.data["gen_ai.conversation.id"]))
                .find(Boolean)
            : undefined;
          const logConv = asNonEmptyString(log.attributes["gen_ai.conversation.id"]);
          if (!logConv || (turnConv && logConv !== turnConv)) {
            missing.push(log.body ?? "log");
          }
        }
        results.push(
          missing.length === 0
            ? makeResult(def, "pass", `All ${capture.logs.length} log(s) carry gen_ai.conversation.id attribute.`)
            : makeResult(def, "fail", `${missing.length} log(s) missing or mismatched gen_ai.conversation.id attribute: ${missing.join(", ")}`),
        );
        break;
      }

      case "no-deprecated-attributes": {
        if (spans.length === 0) {
          results.push(makeResult(def, "inconclusive", "No spans captured."));
          break;
        }
        const deprecatedEntries = Object.values(conventions.deprecatedAttributes);
        const badSpanIds: string[] = [];
        const hits: string[] = [];
        for (const s of spans) {
          const keys = Object.keys(s.data);
          for (const key of keys) {
            const match = deprecatedEntries.find((entry) => matchesDeprecatedPattern(key, entry.key));
            if (!match) continue;
            if (match.replacement === null || s.data[match.replacement] === undefined) {
              badSpanIds.push(s.span_id);
              hits.push(
                `${s.span_id}: deprecated "${key}"${match.replacement ? ` without "${match.replacement}"` : ""}`,
              );
            }
          }
        }
        results.push(
          hits.length === 0
            ? makeResult(def, "pass", `No deprecated attributes without replacements across ${spans.length} span(s).`, spans.map((s) => s.span_id))
            : makeResult(def, "fail", hits.join("; "), badSpanIds),
        );
        break;
      }
    }
  }

  return results;
}
