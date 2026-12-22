import { checkObservations } from "./observations.ts";
import { loadContracts } from "../contracts/schema.ts";
import { evaluatePrivacyChecks, isOptedOutDropScenario } from "./privacy-checks.ts";
import { evaluateRequestRules } from "./request-rules.ts";
import { evaluateRowChecks } from "./row-checks.ts";
import { evaluateSharedChecks } from "./shared-checks.ts";
import { buildSpanTree } from "./tree.ts";
import type { CheckResult, EvaluationContext, ScenarioEvaluation } from "./types.ts";

export function evaluateScenario(
  ctx: Omit<EvaluationContext, "tree">,
  runMeta: {
    didHappen: boolean;
    blocked: boolean;
    exitCode: number | null;
    recordedModelCalls: number;
    strictModeMisses: number;
    costUsd: number;
  },
): ScenarioEvaluation {
  const contracts = loadContracts();
  const rowContract = contracts.rowsById.get(ctx.manifest.row);
  if (!rowContract) {
    throw new Error(`Unknown row contract "${ctx.manifest.row}"`);
  }

  const tree = buildSpanTree(
    ctx.capture.spans,
    ctx.capture.events,
    ctx.capture.logs,
    { turnJoinAttribute: rowContract.turnJoinAttribute },
  );
  const fullCtx: EvaluationContext = { ...ctx, tree };

  const expectedMap = new Map<string, string>();
  const expectedMissing = new Map<string, string[]>();
  for (const ef of ctx.manifest.expectedFailures) {
    expectedMap.set(ef.check, ef.ledger);
    if (ef.missing) expectedMissing.set(ef.check, ef.missing);
  }

  let checks: CheckResult[] = [];

  if (!runMeta.didHappen) {
    // Empty/unconfirmed run: every applicable check becomes inconclusive (never passes).
    for (const def of [...contracts.shared.checks, ...rowContract.checks]) {
      const ledgerId = expectedMap.get(def.id);
      checks.push({
        id: def.id,
        level: def.level.startsWith("required")
          ? "required"
          : def.level.startsWith("pending")
            ? "pending"
            : "advice",
        status: "inconclusive",
        expectedFailure: Boolean(ledgerId),
        ...(ledgerId ? { ledgerId } : {}),
        detail: "Scenario run did not produce confirmed execution + model calls.",
        spanIds: [],
      });
    }
  } else if (isOptedOutDropScenario(fullCtx)) {
    // Pattern 6 off scenario checks privacy only (expects 0 spans).
    checks = evaluatePrivacyChecks(fullCtx);
  } else {
    const sharedResults = evaluateSharedChecks(contracts.shared.checks, fullCtx, runMeta.recordedModelCalls);
    const rowResults = evaluateRowChecks(rowContract.checks, fullCtx);
    const privacyResults = evaluatePrivacyChecks(fullCtx);
    const requestRuleResults = evaluateRequestRules(ctx.recordedCalls, ctx.manifest.upstreams);
    checks = [...sharedResults, ...rowResults, ...privacyResults, ...requestRuleResults];
  }

  if (ctx.evidence) checkObservations(fullCtx, ctx.evidence, checks, contracts.shared.observations);

  const unexpectedFailures: string[] = [];
  const unexpectedPasses: string[] = [];
  const inconclusiveChecks: string[] = [];

  for (const check of checks) {
    const ledgerId = expectedMap.get(check.id);
    if (ledgerId) {
      check.expectedFailure = true;
      check.ledgerId = ledgerId;
      // A narrowed expected failure covers only the named gap; a fail for any other reason is a regression.
      const allowed = expectedMissing.get(check.id);
      if (allowed && check.status === "fail") {
        const found = check.missing ?? [];
        if (found.length === 0 || found.some((m) => !allowed.includes(m))) {
          check.expectedFailure = false;
          check.detail += ` (expected to miss only: ${allowed.join(", ")})`;
        }
      }
    }

    if (check.status === "inconclusive" && check.level === "required") {
      inconclusiveChecks.push(check.id);
    }

    if (check.level === "required") {
      if (check.status === "fail" && !check.expectedFailure) {
        unexpectedFailures.push(check.id);
      } else if (check.status === "pass" && check.expectedFailure) {
        unexpectedPasses.push(check.id);
      }
    }
  }

  if (runMeta.strictModeMisses > 0) {
    unexpectedFailures.push("emulate-strict-mode");
  }
  if (runMeta.blocked) {
    unexpectedFailures.push("live-spend-cap-blocked");
  }
  if (ctx.capture.failures.length > 0) {
    unexpectedFailures.push("receiver-parse-failure");
  }
  if (ctx.capture.forwardingErrors.length > 0) {
    unexpectedFailures.push("sentry-forwarding-failed");
  }

  const passed =
    runMeta.didHappen &&
    unexpectedFailures.length === 0 &&
    inconclusiveChecks.length === 0;

  return {
    cell: ctx.cell,
    row: ctx.manifest.row,
    scenario: ctx.scenarioName,
    mode: ctx.mode,
    didHappen: runMeta.didHappen,
    blocked: runMeta.blocked,
    exitCode: runMeta.exitCode,
    recordedModelCalls: runMeta.recordedModelCalls,
    strictModeMisses: runMeta.strictModeMisses,
    costUsd: runMeta.costUsd,
    checks,
    unexpectedFailures,
    unexpectedPasses,
    inconclusiveChecks,
    passed,
  };
}
