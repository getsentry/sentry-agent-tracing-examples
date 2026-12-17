import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  addUsdMicros,
  asCapacityRequestId,
  asCommandId,
  asDeliveryId,
  asTicketKey,
  asUsdMicros,
} from "../core/factory-types.ts";
import type {
  CommandId,
  DeliveryId,
  ReconcileSnapshot,
  TicketKey,
  UsdMicros,
} from "../core/factory-types.ts";
import { hasText } from "../core/text.ts";
import { required } from "../testing/required.ts";
import { capacityMachine, createCapacityState } from "./capacity-machine.ts";
import type { CapacityState } from "./capacity-machine.ts";
import { parseFactoryBranchName, ticketKeyToBranchName } from "./command-id.ts";
import { fixLoopMachine } from "./fix-loop-machine.ts";
import type { FixLoopState } from "./fix-loop-machine.ts";
import { intakeWebhook } from "./intake.ts";
import type { IntakeInput } from "./intake.ts";
import { INITIAL_SANDBOX_STATE, sandboxMachine } from "./sandbox-machine.ts";
import type { SandboxState } from "./sandbox-machine.ts";
import { INITIAL_SETUP_STATE, setupMachine } from "./setup-machine.ts";
import type { SetupState } from "./setup-machine.ts";
import { replay } from "./ticket-history.ts";
import type { JournalEntry } from "./ticket-history.ts";
import {
  isCapacityOperation,
  applyCommandResult,
  capacityGrantToTicketEvent,
  createInitialTicketState,
  createTicketRecord,
  DEFAULT_AGENT_COST_ESTIMATES,
  DEFAULT_TICKET_BUDGET_MICROS,
  MAX_COMMAND_RETRIES,
  markCommandsDispatched,
  planReconcileEvents,
  receiveTicketEvent,
  ticketMachine,
  toCapacityRequestEvent,
} from "./ticket-machine.ts";
import type {
  CommandExecutionResult,
  TicketEvent,
  TicketRecord,
  TicketState,
} from "./ticket-machine.ts";

interface SimulatedWorld {
  issueStatus: "unresolved" | "resolved" | "ignored";
  prStatus: "none" | "open" | "merged" | "closed";
  hasBranch: boolean;
  sandboxRunning: boolean;
  readonly seenSideEffectIds: Set<string>;
  readonly claims: number[];
  readonly agentRuns: {
    readonly role: string;
    readonly deliveryId?: DeliveryId;
  }[];
  readonly notes: string[];
  readonly pushes: string[];
  prsOpened: number;
  prsClosed: number;
  branchesDeleted: number;
  nextPrNumber: number;
  activePrNumber?: number;
}

interface ScenarioSpec {
  readonly entry: "alert_fired" | "assigned";
  readonly verdict: "fix" | "instrument" | "report" | "decline";
  readonly reviewSendBacks: number;
  readonly ciFailureCycles: number;
  readonly prReviewCycles: number;
  readonly resolution: "merge" | "close_pr" | "ignore";
  readonly faultKind:
    | "none"
    | "budget_spent_triage"
    | "budget_spent_fix"
    | "needs_you_triage"
    | "needs_you_open_pr";
  readonly resumeVia: "assigned" | "issue_commented";
  readonly regressAfterMerge: boolean;
}

interface ChaosFaults {
  readonly duplicateWebhooks: boolean;
  readonly dropFirstCommandResultCount: number;
  readonly transientRetriesBeforeSuccess: number;
  readonly moneyCommandTransientRetries: number;
  readonly grantViaAsyncPushNotification: boolean;
  readonly outOfOrderResolveBeforeMerge: boolean;
  readonly resolveReportedBeforeNote: boolean;
  readonly sendExtraAlertWhileActive: boolean;
  readonly injectStaleAttemptResult: boolean;
  readonly resumeStuckBeforePendingDrains: boolean;
  readonly reorderPendingCommands: boolean;
  readonly reassignBeforeCleanupDrains: boolean;
}

const scenarioSpecArbitrary: fc.Arbitrary<ScenarioSpec> = fc.record({
  entry: fc.constantFrom("alert_fired" as const, "assigned" as const),
  verdict: fc.constantFrom(
    "fix" as const,
    "instrument" as const,
    "report" as const,
    "decline" as const
  ),
  reviewSendBacks: fc.integer({ min: 0, max: 2 }),
  ciFailureCycles: fc.integer({ min: 0, max: 1 }),
  prReviewCycles: fc.integer({ min: 0, max: 1 }),
  resolution: fc.constantFrom(
    "merge" as const,
    "close_pr" as const,
    "ignore" as const
  ),
  faultKind: fc.constantFrom(
    "none" as const,
    "budget_spent_triage" as const,
    "budget_spent_fix" as const,
    "needs_you_triage" as const,
    "needs_you_open_pr" as const
  ),
  resumeVia: fc.constantFrom("assigned" as const, "issue_commented" as const),
  regressAfterMerge: fc.boolean(),
});

const chaosFaultsArbitrary: fc.Arbitrary<ChaosFaults> = fc.record({
  duplicateWebhooks: fc.boolean(),
  dropFirstCommandResultCount: fc.integer({ min: 0, max: 3 }),
  transientRetriesBeforeSuccess: fc.integer({ min: 0, max: 2 }),
  moneyCommandTransientRetries: fc.integer({ min: 0, max: 2 }),
  grantViaAsyncPushNotification: fc.boolean(),
  outOfOrderResolveBeforeMerge: fc.boolean(),
  resolveReportedBeforeNote: fc.boolean(),
  sendExtraAlertWhileActive: fc.boolean(),
  injectStaleAttemptResult: fc.boolean(),
  resumeStuckBeforePendingDrains: fc.boolean(),
  reorderPendingCommands: fc.boolean(),
  reassignBeforeCleanupDrains: fc.boolean(),
});

const createWorld = (): SimulatedWorld => ({
  issueStatus: "unresolved",
  prStatus: "none",
  hasBranch: false,
  sandboxRunning: false,
  seenSideEffectIds: new Set<string>(),
  claims: [],
  agentRuns: [],
  notes: [],
  pushes: [],
  prsOpened: 0,
  prsClosed: 0,
  branchesDeleted: 0,
  nextPrNumber: 7,
  activePrNumber: undefined,
});

const recordOnce = (
  world: SimulatedWorld,
  commandId: string,
  effect: () => void
): void => {
  if (world.seenSideEffectIds.has(commandId)) {
    return;
  }
  world.seenSideEffectIds.add(commandId);
  effect();
};

const executeScenario = (
  spec: ScenarioSpec,
  chaos: ChaosFaults | null
): {
  readonly record: TicketRecord;
  readonly capacity: CapacityState;
  readonly world: SimulatedWorld;
  readonly pausedInStuckForBudget: boolean;
} => {
  const ticketKey = asTicketKey("SKILL-STUDIO-API-2");
  // Set tight per-attempt budget for budget_spent scenarios so real paid costMicros triggers enforcement.
  const scenarioBudget = () => {
    if (spec.faultKind === "budget_spent_triage") {
      return asUsdMicros(80_000);
    }
    if (spec.faultKind === "budget_spent_fix") {
      return asUsdMicros(550_000);
    }
    return DEFAULT_TICKET_BUDGET_MICROS;
  };
  const budgetLimitMicros: UsdMicros = scenarioBudget();

  const initial = createTicketRecord(ticketKey, { budgetLimitMicros });
  let record = initial;
  const journal: JournalEntry[] = [];
  const settle = (
    commandId: CommandId,
    attempt: number,
    result: CommandExecutionResult
  ) => {
    const step = applyCommandResult(record, commandId, attempt, result);
    if (step.applied) {
      journal.push({
        version: 1,
        input: { kind: "result", commandId, attempt, result },
      });
    }
    return step;
  };
  let capacity = createCapacityState(
    { reviewSlots: 3, dailySpendMicros: asUsdMicros(50_000_000) },
    "2026-12-06"
  );
  const world = createWorld();

  let seqDelivery = 0;
  const nextDelivery = (): DeliveryId => {
    seqDelivery += 1;
    return asDeliveryId(`del-${seqDelivery}`);
  };

  const sendWebhook = (event: TicketEvent) => {
    const id = nextDelivery();
    const first = receiveTicketEvent(record, event, id);
    journal.push({
      version: 1,
      input: { kind: "delivery", event, deliveryId: id },
    });
    ({ record } = first);
    if (chaos?.duplicateWebhooks === true) {
      const dup = receiveTicketEvent(record, event, id);
      expect(dup.duplicateDelivery).toBe(true);
      expect(dup.applied).toBe(false);
      ({ record } = dup);
    }
  };

  let remainingSendBacks = spec.reviewSendBacks;
  let remainingCiFails = spec.ciFailureCycles;
  let remainingPrReviews = spec.prReviewCycles;
  let needsYouInjected = false;
  let droppedResultBudget = chaos?.dropFirstCommandResultCount ?? 0;
  let retriesUsed = 0;
  let moneyRetriesUsed = 0;
  let extraAlertSent = false;
  let inRegressionAttempt = false;
  const resolvedAttempts = new Set<number>();
  let delayedMergePending = false;
  let reportedResolvedSent = false;
  let pausedInStuckForBudget = false;
  const fixerCommits = new Map<string, string>();

  const entryEvent: TicketEvent =
    spec.entry === "alert_fired"
      ? {
          kind: "alert_fired",
          issueUrl: "https://sentry.io/issues/2",
          title: "TypeError",
        }
      : { kind: "assigned" };
  sendWebhook(entryEvent);

  const retiredOrOldCommandSamples: {
    commandId: CommandId;
    attempt: number;
  }[] = [];

  const resumeStuck = (): boolean => {
    if (record.state.kind === "stuck" && record.pendingCommands.length === 0) {
      sendWebhook(
        spec.resumeVia === "assigned"
          ? { kind: "assigned", comment: "Token refreshed" }
          : {
              kind: "issue_commented",
              comment: "Please retry with new limit",
            }
      );
      return true;
    }
    return false;
  };

  const deliverResolution = (): boolean => {
    if (
      record.state.kind === "reported" &&
      !reportedResolvedSent &&
      record.pendingCommands.length === 0
    ) {
      reportedResolvedSent = true;
      world.issueStatus = "resolved";
      sendWebhook({ kind: "issue_resolved" });
      return true;
    }

    if (
      (record.state.kind === "merged" || record.state.kind === "resolved") &&
      delayedMergePending &&
      record.pendingCommands.length === 0
    ) {
      delayedMergePending = false;
      const mergedPr = world.activePrNumber ?? 7;
      world.activePrNumber = undefined;
      sendWebhook({
        kind: "pr_merged",
        prNumber: mergedPr,
        repo: "sergical/skill-studio",
      });
      return true;
    }

    if (
      (record.state.kind === "merged" || record.state.kind === "resolved") &&
      spec.resolution === "merge" &&
      spec.regressAfterMerge &&
      !inRegressionAttempt &&
      (chaos?.reassignBeforeCleanupDrains === true
        ? !delayedMergePending &&
          record.pendingCommands.every(
            (c) =>
              c.command.kind === "stop_sandbox" ||
              c.command.kind === "settle_capacity"
          )
        : record.pendingCommands.length === 0)
    ) {
      inRegressionAttempt = true;
      world.issueStatus = "unresolved";
      world.prStatus = "none";
      sendWebhook({ kind: "issue_regressed" });
      return true;
    }
    return false;
  };

  const advancePr = (): boolean => {
    if (
      record.state.kind === "pr_open" &&
      record.state.hasOpenPr &&
      !resolvedAttempts.has(record.state.attempt)
    ) {
      if (!inRegressionAttempt && remainingCiFails > 0) {
        remainingCiFails -= 1;
        sendWebhook({
          kind: "ci_failed",
          logExcerpt: "vitest failed",
          checkSuiteId: 101,
          repo: "sergical/skill-studio",
          headSha: record.state.lastCommitSha ?? "sha-1",
        });
        return true;
      }
      if (!inRegressionAttempt && remainingPrReviews > 0) {
        remainingPrReviews -= 1;
        sendWebhook({
          kind: "changes_requested",
          comment: "Add assertion",
          prNumber: world.activePrNumber ?? 7,
          repo: "sergical/skill-studio",
        });
        return true;
      }

      if (spec.resolution === "merge") {
        resolvedAttempts.add(record.state.attempt);
        world.prStatus = "merged";
        world.issueStatus = "resolved";
        if (chaos?.outOfOrderResolveBeforeMerge === true) {
          delayedMergePending = true;
        } else {
          const mergedPr = world.activePrNumber ?? 7;
          world.activePrNumber = undefined;
          sendWebhook({
            kind: "pr_merged",
            prNumber: mergedPr,
            repo: "sergical/skill-studio",
          });
        }
        sendWebhook({ kind: "issue_resolved" });
        return true;
      }

      if (spec.resolution === "close_pr") {
        resolvedAttempts.add(record.state.attempt);
        world.prStatus = "closed";
        const closedPr = world.activePrNumber ?? 7;
        world.activePrNumber = undefined;
        sendWebhook({
          kind: "pr_closed",
          prNumber: closedPr,
          repo: "sergical/skill-studio",
        });
        return true;
      }

      if (spec.resolution === "ignore") {
        resolvedAttempts.add(record.state.attempt);
        world.issueStatus = "ignored";
        sendWebhook({ kind: "issue_ignored" });
        return true;
      }
    }
    return false;
  };

  const dispatchNext = (ticks: number): void => {
    const cmdIndex =
      chaos?.reorderPendingCommands === true &&
      record.pendingCommands.length > 1
        ? ticks % record.pendingCommands.length
        : 0;
    const entry = required(record.pendingCommands[cmdIndex]);
    const cmd = entry.command;
    if (!entry.dispatched) {
      journal.push({
        version: 1,
        input: { kind: "dispatch", commandId: cmd.commandId },
      });
    }
    record = markCommandsDispatched(record, [cmd.commandId]);
    const injectStaleOrDroppedResult = (): boolean => {
      if (
        chaos?.injectStaleAttemptResult === true &&
        retiredOrOldCommandSamples.length > 0 &&
        ticks % 5 === 0
      ) {
        const stale = required(retiredOrOldCommandSamples[0]);
        const dropped = settle(stale.commandId, stale.attempt, {
          kind: "ack",
        });
        expect(dropped.applied).toBe(false);
        ({ record } = dropped);
      }

      // Transient error on a money command: must stay pending and keep rearmAlarm true.
      if (
        chaos &&
        moneyRetriesUsed < chaos.moneyCommandTransientRetries &&
        (cmd.kind === "settle_capacity" || cmd.kind === "release_slot")
      ) {
        moneyRetriesUsed += 1;
        const moneyRetry = settle(cmd.commandId, entry.attempt, {
          kind: "retryable_error",
          reason: "Capacity timeout",
        });
        expect(moneyRetry.rearmAlarm).toBe(true);
        expect(
          moneyRetry.record.pendingCommands.some(
            (c) => c.command.commandId === cmd.commandId
          )
        ).toBe(true);
        ({ record } = moneyRetry);
        return true;
      }
      return false;
    };

    const injectFailure = (): boolean => {
      // Simulate lost command result before Ticket records completion: alarm re-dispatches identical commandId.
      if (
        droppedResultBudget > 0 &&
        (cmd.kind === "note_issue" ||
          cmd.kind === "push_branch" ||
          cmd.kind === "open_pr")
      ) {
        droppedResultBudget -= 1;
        if (cmd.kind === "note_issue") {
          recordOnce(world, cmd.commandId, () => {
            world.notes.push(cmd.body);
          });
        } else if (cmd.kind === "push_branch") {
          expect(world.sandboxRunning).toBe(true);
          world.hasBranch = true;
          recordOnce(world, cmd.commandId, () => {
            world.pushes.push(`${cmd.round}:${cmd.commitSha ?? "sha"}`);
          });
        } else if (cmd.kind === "open_pr") {
          world.prStatus = "open";
          recordOnce(world, cmd.commandId, () => {
            if (world.activePrNumber === undefined) {
              world.activePrNumber = world.nextPrNumber;
              world.nextPrNumber += 1;
            }
            world.prsOpened += 1;
          });
        }
        return true;
      }

      if (
        chaos &&
        retriesUsed < chaos.transientRetriesBeforeSuccess &&
        (cmd.kind === "gather_evidence" || cmd.kind === "push_branch")
      ) {
        retriesUsed += 1;
        const retried = settle(cmd.commandId, entry.attempt, {
          kind: "retryable_error",
          reason: "503 temporary upstream error",
        });
        expect(retried.applied).toBe(true);
        ({ record } = retried);
        return true;
      }
      return false;
    };

    if (injectStaleOrDroppedResult()) {
      return;
    }

    if (injectFailure()) {
      return;
    }

    const finishCommand = (result: CommandExecutionResult | null): void => {
      if (result) {
        const applied = settle(cmd.commandId, entry.attempt, result);
        expect(applied.applied).toBe(true);
        ({ record } = applied);
        if (
          record.state.kind === "stuck" &&
          record.state.stuckReason?.startsWith("Budget spent") === true
        ) {
          pausedInStuckForBudget = true;
        }
        retiredOrOldCommandSamples.push({
          commandId: cmd.commandId,
          attempt: entry.attempt,
        });
      }
    };

    let result: CommandExecutionResult | null = null;
    if (isCapacityOperation(cmd)) {
      const runCapacity = () => {
        switch (cmd.kind) {
          case "request_capacity": {
            const requestCapacity = (): void => {
              const capRes = capacityMachine.transition(
                capacity,
                toCapacityRequestEvent(cmd)
              );
              capacity = capRes.next;
              const grantCmd = capRes.commands.find(
                (c) => c.grant.requestId === cmd.request.requestId
              );
              if (grantCmd) {
                if (chaos?.grantViaAsyncPushNotification === true) {
                  // Deliver grant via receiveTicketEvent BEFORE request_capacity ack arrives (Blocker 1 test).
                  const event = capacityGrantToTicketEvent(grantCmd);
                  const deliveryId = asDeliveryId(
                    `grant:${grantCmd.grant.requestId}`
                  );
                  const asyncStep = receiveTicketEvent(
                    record,
                    event,
                    deliveryId
                  );
                  journal.push({
                    version: 1,
                    input: { kind: "delivery", event, deliveryId },
                  });
                  expect(
                    asyncStep.emittedCommands.some(
                      (c) => c.kind === "cancel_capacity_request"
                    )
                  ).toBe(false);
                  expect(
                    asyncStep.retiredCommands.some(
                      (c) => c.commandId === cmd.commandId
                    )
                  ).toBe(false);
                  ({ record } = asyncStep);
                  // Subsequent stale request_capacity ack must be dropped harmlessly.
                  const lateAck = settle(cmd.commandId, entry.attempt, {
                    kind: "ack",
                  });
                  expect(lateAck.applied).toBe(false);
                  ({ record } = lateAck);
                  result = null;
                } else {
                  result = {
                    kind: "event",
                    event: capacityGrantToTicketEvent(grantCmd),
                  };
                }
              }
            };

            requestCapacity();
            break;
          }
          case "settle_capacity": {
            capacity = capacityMachine.transition(capacity, {
              kind: "settle",
              requestId: cmd.reservationId,
              actualMicros: cmd.actualMicros,
            }).next;
            result = { kind: "ack" };
            break;
          }
          case "release_capacity": {
            capacity = capacityMachine.transition(capacity, {
              kind: "release_reservation",
              requestId: cmd.reservationId,
            }).next;
            result = { kind: "ack" };
            break;
          }
          case "release_slot": {
            capacity = capacityMachine.transition(capacity, {
              kind: "release_slot",
              slotGrantId: cmd.slotGrantId,
            }).next;
            result = { kind: "ack" };
            break;
          }
          case "cancel_capacity_request": {
            capacity = capacityMachine.transition(capacity, {
              kind: "cancel",
              requestId: cmd.requestId,
            }).next;
            result = { kind: "ack" };
            break;
          }
          case "collect_capacity": {
            result = {
              kind: "collect_result",
              finished: true,
              costMicros: asUsdMicros(10_000),
            };
            break;
          }
          default: {
            throw new Error("Unexpected capacity command");
          }
        }
      };
      runCapacity();
    } else {
      const simulateWork = (): void => {
        switch (cmd.kind) {
          case "gather_evidence": {
            result = { kind: "ack" };
            break;
          }
          case "claim_issue": {
            recordOnce(world, cmd.commandId, () => {
              world.claims.push(entry.attempt);
            });
            result = { kind: "ack" };
            break;
          }
          case "start_sandbox": {
            world.sandboxRunning = true;
            result = {
              kind: "event",
              event: { kind: "sandbox_ready" },
              costMicros: asUsdMicros(40_000),
            };
            break;
          }
          case "stop_sandbox": {
            world.sandboxRunning = false;
            result = { kind: "ack" };
            break;
          }
          case "stop_agent":
          case "report_factory_error": {
            result = { kind: "ack" };
            break;
          }
          case "run_triager": {
            const triageIssue = (): void => {
              expect(cmd.deliveryId).toBeDefined();
              recordOnce(world, cmd.commandId, () => {
                world.agentRuns.push({
                  role: `triager:a${cmd.attempt}`,
                  deliveryId: cmd.deliveryId,
                });
              });
              const triagerCost = asUsdMicros(80_000);
              if (
                !needsYouInjected &&
                !inRegressionAttempt &&
                spec.faultKind === "needs_you_triage"
              ) {
                needsYouInjected = true;
                result = {
                  kind: "needs_you_error",
                  reason: "401 Sentry token expired",
                  costMicros: triagerCost,
                };
                return;
              }
              const effectiveVerdict = inRegressionAttempt
                ? "fix"
                : spec.verdict;
              result = {
                kind: "event",
                event: {
                  kind: "triaged",
                  verdict: effectiveVerdict,
                  summary: `verdict=${effectiveVerdict}`,
                  targetRepo: "sergical/skill-studio",
                  findings:
                    effectiveVerdict === "report"
                      ? "Trace findings"
                      : undefined,
                  reason: effectiveVerdict === "decline" ? "Noise" : undefined,
                },
                costMicros: triagerCost,
              };
            };

            triageIssue();
            break;
          }
          case "run_fixer": {
            const writeFix = (): void => {
              expect(cmd.deliveryId).toBeDefined();
              recordOnce(world, cmd.commandId, () => {
                world.agentRuns.push({
                  role: `fixer:a${cmd.attempt}:r${cmd.round}`,
                  deliveryId: cmd.deliveryId,
                });
              });
              const sha =
                fixerCommits.get(cmd.commandId) ??
                (() => {
                  const allocated = `sha-${fixerCommits.size + 1}`;
                  fixerCommits.set(cmd.commandId, allocated);
                  return allocated;
                })();
              result = {
                kind: "event",
                event: { kind: "change_submitted", commitSha: sha },
                costMicros: asUsdMicros(500_000),
              };
            };

            writeFix();
            break;
          }
          case "push_branch": {
            // Container disk must still be running when pushing code (Blocker 5 check).
            expect(world.sandboxRunning).toBe(true);
            world.hasBranch = true;
            recordOnce(world, cmd.commandId, () => {
              world.pushes.push(`${cmd.round}:${cmd.commitSha ?? "sha"}`);
            });
            result =
              cmd.purpose === "save_stuck"
                ? { kind: "ack", branchPushed: true }
                : { kind: "event", event: { kind: "pushed" } };
            break;
          }
          case "run_reviewer": {
            const reviewFix = (): void => {
              expect(cmd.deliveryId).toBeDefined();
              recordOnce(world, cmd.commandId, () => {
                world.agentRuns.push({
                  role: `reviewer:a${cmd.attempt}:r${cmd.round}`,
                  deliveryId: cmd.deliveryId,
                });
              });
              const reviewerCost = asUsdMicros(200_000);
              if (!inRegressionAttempt && remainingSendBacks > 0) {
                remainingSendBacks -= 1;
                result = {
                  kind: "event",
                  event: {
                    kind: "reviewer_sent_back",
                    review: "Cover edge case",
                  },
                  costMicros: reviewerCost,
                };
                return;
              }
              result = {
                kind: "event",
                event: {
                  kind: "reviewer_passed",
                  prTitle: "Fixes SKILL-STUDIO-API-2",
                  prSummary: "Validated fix",
                },
                costMicros: reviewerCost,
              };
            };

            reviewFix();
            break;
          }
          case "open_pr": {
            const openPr = (): void => {
              if (
                !needsYouInjected &&
                !inRegressionAttempt &&
                spec.faultKind === "needs_you_open_pr"
              ) {
                needsYouInjected = true;
                result = {
                  kind: "needs_you_error",
                  reason: "403 GitHub App token missing",
                };
                return;
              }
              world.prStatus = "open";
              recordOnce(world, cmd.commandId, () => {
                if (world.activePrNumber === undefined) {
                  world.activePrNumber = world.nextPrNumber;
                  world.nextPrNumber += 1;
                }
                world.prsOpened += 1;
              });
              result = {
                kind: "ack",
                prOpened: true,
                prNumber: world.activePrNumber,
                repo: "sergical/skill-studio",
              };
            };

            openPr();
            break;
          }
          case "close_pr": {
            world.prStatus = "closed";
            world.activePrNumber = undefined;
            recordOnce(world, cmd.commandId, () => {
              world.prsClosed += 1;
            });
            result = { kind: "ack" };
            break;
          }
          case "delete_branch": {
            world.hasBranch = false;
            recordOnce(world, cmd.commandId, () => {
              world.branchesDeleted += 1;
            });
            result = { kind: "ack" };
            break;
          }
          case "note_issue": {
            recordOnce(world, cmd.commandId, () => {
              world.notes.push(cmd.body);
            });
            result = { kind: "ack" };
            break;
          }
          case "reconcile": {
            const snapshot: ReconcileSnapshot = {
              issueStatus: world.issueStatus,
              prStatus: world.prStatus,
              prNumber: world.activePrNumber,
              repo: "sergical/skill-studio",
            };
            result = { kind: "reconcile_snapshot", snapshot };
            break;
          }
          default: {
            throw new Error("Unexpected ticket command");
          }
        }
      };

      simulateWork();
    }

    finishCommand(result);
  };

  const deliverEvents = (): boolean => {
    // Allow early issue_resolved while note_issue is still pending in reported (Blocker 6 test).
    if (
      chaos?.resolveReportedBeforeNote === true &&
      record.state.kind === "reported" &&
      !reportedResolvedSent &&
      record.pendingCommands.some((c) => c.command.kind === "note_issue")
    ) {
      reportedResolvedSent = true;
      world.issueStatus = "resolved";
      sendWebhook({ kind: "issue_resolved" });
      expect(
        record.pendingCommands.some((c) => c.command.kind === "note_issue")
      ).toBe(true);
      return true;
    }

    const hasPendingPhaseWork = record.pendingCommands.some(
      (c) =>
        c.command.kind === "claim_issue" ||
        c.command.kind === "open_pr" ||
        c.command.kind === "note_issue" ||
        c.command.kind === "close_pr" ||
        c.command.kind === "delete_branch"
    );

    if (record.pendingCommands.length === 0 || !hasPendingPhaseWork) {
      if (advancePr()) {
        return true;
      }

      if (deliverResolution()) {
        return true;
      }
      if (resumeStuck()) {
        return true;
      }
    }

    if (
      chaos?.resumeStuckBeforePendingDrains === true &&
      record.state.kind === "stuck"
    ) {
      sendWebhook(
        spec.resumeVia === "assigned"
          ? { kind: "assigned", comment: "Token refreshed" }
          : { kind: "issue_commented", comment: "Please retry with new limit" }
      );
      return true;
    }
    return false;
  };

  for (let ticks = 0; ticks < 400; ticks += 1) {
    if (deliverEvents()) {
      continue;
    }

    if (
      chaos?.sendExtraAlertWhileActive === true &&
      !extraAlertSent &&
      record.state.kind === "triaging"
    ) {
      extraAlertSent = true;
      const beforeTrigger = record.state.triggerDeliveryId;
      sendWebhook({
        kind: "alert_fired",
        issueUrl: "https://sentry.io/issues/2",
        title: "TypeError",
      });
      // Unmatched reconcile must not overwrite the active triggering delivery id.
      expect(record.state.triggerDeliveryId).toBe(beforeTrigger);
    }

    if (record.pendingCommands.length === 0) {
      break;
    }

    dispatchNext(ticks);
  }

  // Persisting and replaying only accepted inputs preserves the entire record,
  // including spend, pending command IDs and duplicate protection.
  let restored = initial;
  for (const change of structuredClone(journal)) {
    restored = replay(restored, change);
  }
  expect(restored).toEqual(record);
  return { record, capacity, world, pausedInStuckForBudget };
};

const grantStep = (state: TicketState): TicketState => {
  const req = state.pendingCapacityRequestId;
  if (!req) {
    return state;
  }
  return ticketMachine.transition(state, {
    kind: "capacity_granted",
    requestId: req,
    slotGrantId: req,
    reservationId: req,
  }).next;
};

const driveToDispatchedOpenPr = (startRecord: TicketRecord, tag: string) => {
  let rec = startRecord;
  const triReq = required(
    rec.pendingCommands.find((c) => c.command.kind === "request_capacity")
  ).command;
  if (triReq.kind !== "request_capacity") {
    throw new Error("Expected triage request");
  }
  let cap = createCapacityState(
    { reviewSlots: 2, dailySpendMicros: asUsdMicros(10_000_000) },
    "2026-12-06"
  );
  const tGrant = capacityMachine.transition(
    cap,
    toCapacityRequestEvent(triReq)
  );
  cap = tGrant.next;
  rec = applyCommandResult(
    markCommandsDispatched(rec, [triReq.commandId]),
    triReq.commandId,
    rec.state.attempt,
    {
      kind: "event",
      event: capacityGrantToTicketEvent(required(tGrant.commands[0])),
    }
  ).record;
  const gatherCmd = required(
    rec.pendingCommands.find((c) => c.command.kind === "gather_evidence")
  ).command;
  rec = applyCommandResult(
    markCommandsDispatched(rec, [gatherCmd.commandId]),
    gatherCmd.commandId,
    rec.state.attempt,
    { kind: "ack" }
  ).record;
  const triCmd = required(
    rec.pendingCommands.find((c) => c.command.kind === "run_triager")
  ).command;
  rec = applyCommandResult(
    markCommandsDispatched(rec, [triCmd.commandId]),
    triCmd.commandId,
    rec.state.attempt,
    {
      kind: "event",
      event: {
        kind: "triaged",
        verdict: "fix",
        summary: "Fix",
        targetRepo: "sergical/skill-studio",
      },
    }
  ).record;
  const fixCapReq = required(
    rec.pendingCommands.find((c) => c.command.kind === "request_capacity")
  ).command;
  if (fixCapReq.kind !== "request_capacity") {
    throw new Error("Expected fixer cap request");
  }
  const fGrant = capacityMachine.transition(
    cap,
    toCapacityRequestEvent(fixCapReq)
  );
  cap = fGrant.next;
  rec = applyCommandResult(
    markCommandsDispatched(rec, [fixCapReq.commandId]),
    fixCapReq.commandId,
    rec.state.attempt,
    {
      kind: "event",
      event: capacityGrantToTicketEvent(required(fGrant.commands[0])),
    }
  ).record;
  const sbCmd = required(
    rec.pendingCommands.find((c) => c.command.kind === "start_sandbox")
  ).command;
  rec = applyCommandResult(
    markCommandsDispatched(rec, [sbCmd.commandId]),
    sbCmd.commandId,
    rec.state.attempt,
    { kind: "event", event: { kind: "sandbox_ready" } }
  ).record;
  const fixCmd = required(
    rec.pendingCommands.find((c) => c.command.kind === "run_fixer")
  ).command;
  rec = applyCommandResult(
    markCommandsDispatched(rec, [fixCmd.commandId]),
    fixCmd.commandId,
    rec.state.attempt,
    {
      kind: "event",
      event: { kind: "change_submitted", commitSha: `sha-${tag}` },
    }
  ).record;
  const pushCmd = required(
    rec.pendingCommands.find((c) => c.command.kind === "push_branch")
  ).command;
  rec = applyCommandResult(
    markCommandsDispatched(rec, [pushCmd.commandId]),
    pushCmd.commandId,
    rec.state.attempt,
    { kind: "event", event: { kind: "pushed" } }
  ).record;
  const revReq = required(
    rec.pendingCommands.find((c) => c.command.kind === "request_capacity")
  ).command;
  if (revReq.kind !== "request_capacity") {
    throw new Error("Expected reviewer cap request");
  }
  const rGrant = capacityMachine.transition(
    cap,
    toCapacityRequestEvent(revReq)
  );
  rec = applyCommandResult(
    markCommandsDispatched(rec, [revReq.commandId]),
    revReq.commandId,
    rec.state.attempt,
    {
      kind: "event",
      event: capacityGrantToTicketEvent(required(rGrant.commands[0])),
    }
  ).record;
  const revCmd = required(
    rec.pendingCommands.find((c) => c.command.kind === "run_reviewer")
  ).command;
  rec = applyCommandResult(
    markCommandsDispatched(rec, [revCmd.commandId]),
    revCmd.commandId,
    rec.state.attempt,
    {
      kind: "event",
      event: { kind: "reviewer_passed", prTitle: "Fix", prSummary: "Done" },
    }
  ).record;
  const openCmd = required(
    rec.pendingCommands.find((c) => c.command.kind === "open_pr")
  ).command;
  rec = markCommandsDispatched(rec, [openCmd.commandId]);
  return { record: rec, openCmd };
};

const stepCapacityReq = (rec: TicketRecord, cap: CapacityState) => {
  const reqEntry = rec.pendingCommands.find(
    (c) => c.command.kind === "request_capacity"
  );
  if (!reqEntry || reqEntry.command.kind !== "request_capacity") {
    throw new Error("Expected request_capacity command");
  }
  const dispatched = markCommandsDispatched(rec, [reqEntry.command.commandId]);
  const capRes = capacityMachine.transition(
    cap,
    toCapacityRequestEvent(reqEntry.command)
  );
  const [grant] = capRes.commands;
  if (!grant) {
    return {
      record: dispatched,
      capacity: capRes.next,
      granted: false,
      reqCmd: reqEntry.command,
    };
  }
  const nextRec = applyCommandResult(
    dispatched,
    reqEntry.command.commandId,
    reqEntry.attempt,
    { kind: "event", event: capacityGrantToTicketEvent(grant) }
  ).record;
  return {
    record: nextRec,
    capacity: capRes.next,
    granted: true,
    reqCmd: reqEntry.command,
  };
};

const driveToFixingWithStartSandbox = (options?: {
  readonly ticketKey?: string;
  readonly dailySpendMicros?: UsdMicros;
  readonly budgetLimitMicros?: UsdMicros;
}): {
  record: TicketRecord;
  capacity: CapacityState;
  slotAndSpendRequestedMicros: UsdMicros;
} => {
  const ticketKey = asTicketKey(options?.ticketKey ?? "EDGE-CASE-1");
  let record = createTicketRecord(ticketKey, {
    budgetLimitMicros:
      options?.budgetLimitMicros ?? DEFAULT_TICKET_BUDGET_MICROS,
  });
  let capacity = createCapacityState(
    {
      reviewSlots: 2,
      dailySpendMicros: options?.dailySpendMicros ?? asUsdMicros(20_000_000),
    },
    "2026-12-06"
  );

  ({ record } = receiveTicketEvent(
    record,
    { kind: "assigned" },
    asDeliveryId("d-assign")
  ));
  const triageGrant = stepCapacityReq(record, capacity);
  expect(triageGrant.granted).toBe(true);
  ({ record } = triageGrant);
  ({ capacity } = triageGrant);

  const gather = required(
    record.pendingCommands.find((c) => c.command.kind === "gather_evidence")
  );
  expect(
    record.pendingCommands.some((c) => c.command.kind === "run_triager")
  ).toBe(false);
  ({ record } = applyCommandResult(
    markCommandsDispatched(record, [gather.command.commandId]),
    gather.command.commandId,
    gather.attempt,
    { kind: "ack" }
  ));
  const triager = required(
    record.pendingCommands.find((c) => c.command.kind === "run_triager")
  );
  ({ record } = applyCommandResult(
    markCommandsDispatched(record, [triager.command.commandId]),
    triager.command.commandId,
    triager.attempt,
    {
      kind: "event",
      event: { kind: "triaged", verdict: "fix", summary: "Fix bug" },
      costMicros: asUsdMicros(50_000),
    }
  ));

  const settleTriage = required(
    record.pendingCommands.find((c) => c.command.kind === "settle_capacity")
  );
  record = markCommandsDispatched(record, [settleTriage.command.commandId]);
  if (settleTriage.command.kind === "settle_capacity") {
    capacity = capacityMachine.transition(capacity, {
      kind: "settle",
      requestId: settleTriage.command.reservationId,
      actualMicros: settleTriage.command.actualMicros,
    }).next;
  }
  ({ record } = applyCommandResult(
    record,
    settleTriage.command.commandId,
    settleTriage.attempt,
    {
      kind: "ack",
    }
  ));

  const slotGrant = stepCapacityReq(record, capacity);
  if (!slotGrant.granted) {
    return {
      record: slotGrant.record,
      capacity: slotGrant.capacity,
      slotAndSpendRequestedMicros: slotGrant.reqCmd.request.estimatedMicros,
    };
  }

  return {
    record: slotGrant.record,
    capacity: slotGrant.capacity,
    slotAndSpendRequestedMicros: slotGrant.reqCmd.request.estimatedMicros,
  };
};

const commitShas = (pushes: readonly string[]) =>
  pushes.map((p) => p.split(":").slice(1).join(":"));

const stripStuckNotes = (notes: readonly string[]) =>
  notes.filter((n) => !n.startsWith("Paused") && !n.startsWith("Stopped:"));

describe("Test 4: State machine properties (PRD section 16)", () => {
  it("routes each source's branch back to the same ticket and stage", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("prod", "pr-17"),
        fc.option(fc.stringMatching(/^[a-z][a-z0-9-]{0,15}$/u)),
        fc.stringMatching(/^[A-Z0-9_-]{1,48}$/u),
        (stage, source, item) => {
          const key = asTicketKey(hasText(source) ? `${source}:${item}` : item);
          expect(
            parseFactoryBranchName(ticketKeyToBranchName(stage, key))
          ).toEqual({ stage, branchKey: key });
        }
      )
    );
  });

  it("matches clean in-order final state and recorded side effects under duplicates, lost results, retries, budget limits, and out-of-order webhooks", () => {
    fc.assert(
      fc.property(
        scenarioSpecArbitrary,
        chaosFaultsArbitrary,
        (spec, chaos) => {
          const clean = executeScenario(spec, null);
          const noisy = executeScenario(spec, chaos);

          expect(noisy.record.state.kind).toBe(clean.record.state.kind);
          expect(noisy.record.state.attempt).toBe(clean.record.state.attempt);
          expect(noisy.record.pendingCommands).toHaveLength(0);
          expect(clean.record.pendingCommands).toHaveLength(0);
          expect(noisy.world.sandboxRunning).toBe(false);
          expect(clean.world.sandboxRunning).toBe(false);

          expect(noisy.world.claims).toEqual(clean.world.claims);
          const normalizeRole = (role: string) =>
            chaos.resumeStuckBeforePendingDrains
              ? role.replace(/:r\d+$/u, "")
              : role;
          expect(
            noisy.world.agentRuns.map((r) => normalizeRole(r.role))
          ).toEqual(clean.world.agentRuns.map((r) => normalizeRole(r.role)));

          if (chaos.resumeStuckBeforePendingDrains) {
            expect(stripStuckNotes(noisy.world.notes)).toEqual(
              stripStuckNotes(clean.world.notes)
            );
            expect(noisy.record.totalSpendMicros).toBeLessThanOrEqual(
              clean.record.totalSpendMicros
            );
          } else {
            expect(noisy.world.notes).toEqual(clean.world.notes);
            expect(noisy.record.totalSpendMicros).toBe(
              clean.record.totalSpendMicros
            );
          }

          expect(commitShas(noisy.world.pushes)).toEqual(
            commitShas(clean.world.pushes)
          );
          expect(noisy.world.hasBranch).toBe(clean.world.hasBranch);
          expect(noisy.world.prsOpened).toBe(clean.world.prsOpened);
          expect(noisy.world.prsClosed).toBe(clean.world.prsClosed);
          expect(noisy.world.branchesDeleted).toBe(clean.world.branchesDeleted);
          expect(noisy.capacity.spentTodayMicros).toBe(
            noisy.record.totalSpendMicros
          );
          expect(clean.capacity.spentTodayMicros).toBe(
            clean.record.totalSpendMicros
          );

          if (
            (spec.faultKind === "budget_spent_triage" ||
              spec.faultKind === "budget_spent_fix") &&
            (spec.verdict === "fix" || spec.verdict === "instrument")
          ) {
            expect(clean.pausedInStuckForBudget).toBe(true);
            expect(noisy.pausedInStuckForBudget).toBe(true);
          }

          expect(Object.keys(noisy.capacity.activeSlots)).toHaveLength(0);
          expect(Object.keys(noisy.capacity.openReservations)).toHaveLength(0);
          expect(noisy.capacity.waitingQueue).toHaveLength(0);
        }
      ),
      { numRuns: 250 }
    );
  });

  it("keeps sandbox alive and hasBranch false when push_branch(save_stuck) fails, then retries push on resume", () => {
    const setup = driveToFixingWithStartSandbox({
      ticketKey: "PUSH-STUCK-1",
      budgetLimitMicros: asUsdMicros(500_000),
    });
    let { record } = setup;
    const claim = required(
      record.pendingCommands.find((c) => c.command.kind === "claim_issue")
    );
    const sandbox = required(
      record.pendingCommands.find((c) => c.command.kind === "start_sandbox")
    );
    record = markCommandsDispatched(record, [
      claim.command.commandId,
      sandbox.command.commandId,
    ]);
    ({ record } = applyCommandResult(
      record,
      claim.command.commandId,
      claim.attempt,
      {
        kind: "ack",
      }
    ));
    ({ record } = applyCommandResult(
      record,
      sandbox.command.commandId,
      sandbox.attempt,
      {
        kind: "event",
        event: { kind: "sandbox_ready" },
        costMicros: asUsdMicros(40_000),
      }
    ));

    const fixer = required(
      record.pendingCommands.find((c) => c.command.kind === "run_fixer")
    );
    const fixerDone = applyCommandResult(
      markCommandsDispatched(record, [fixer.command.commandId]),
      fixer.command.commandId,
      fixer.attempt,
      {
        kind: "event",
        event: { kind: "change_submitted", commitSha: "deadbeef" },
        costMicros: asUsdMicros(500_000),
      }
    );
    ({ record } = fixerDone);
    expect(record.state.kind).toBe("stuck");
    expect(record.state.hasBranch).toBe(false);
    expect(record.state.sandboxActive).toBe(true);

    const savePush = required(
      record.pendingCommands.find((c) => c.command.kind === "push_branch")
    );
    expect(savePush).toBeDefined();
    const pushFailed = applyCommandResult(
      markCommandsDispatched(record, [savePush.command.commandId]),
      savePush.command.commandId,
      savePush.attempt,
      { kind: "needs_you_error", reason: "401 push rejected" }
    );
    ({ record } = pushFailed);
    expect(
      pushFailed.emittedCommands.some((c) => c.kind === "stop_sandbox")
    ).toBe(false);
    expect(record.state.kind).toBe("stuck");
    expect(record.state.sandboxActive).toBe(true);
    expect(record.state.pendingStopSandboxAfterPush).toBe(false);
    expect(record.state.stoppedAt?.kind).toBe("push_branch");
    expect(record.state.resumeState).toBe("fixing");

    let cap = setup.capacity;
    const releaseSlotCmd = fixerDone.emittedCommands.find(
      (c) => c.kind === "release_slot"
    );
    if (releaseSlotCmd?.kind === "release_slot") {
      cap = capacityMachine.transition(cap, {
        kind: "release_slot",
        slotGrantId: releaseSlotCmd.slotGrantId,
      }).next;
    }

    const resumed = receiveTicketEvent(
      record,
      { kind: "issue_commented", comment: "GitHub token restored" },
      asDeliveryId("d-resume-push")
    );
    expect(resumed.record.state.kind).toBe("waiting");
    expect(
      resumed.emittedCommands.some((c) => c.kind === "start_sandbox")
    ).toBe(false);
    const slotReq = resumed.emittedCommands.find(
      (c) => c.kind === "request_capacity"
    );
    expect(slotReq?.kind).toBe("request_capacity");
    if (slotReq?.kind !== "request_capacity") {
      throw new Error(
        "Expected request_capacity for slot before resuming push_branch"
      );
    }
    expect(slotReq.request.needsSlot).toBe(true);
    expect(slotReq.request.estimatedMicros).toBe(asUsdMicros(0));

    const capRes = capacityMachine.transition(
      cap,
      toCapacityRequestEvent(slotReq)
    );
    const [slotGrant] = capRes.commands;
    expect(slotGrant).toBeDefined();
    const afterGrant = applyCommandResult(
      markCommandsDispatched(resumed.record, [slotReq.commandId]),
      slotReq.commandId,
      resumed.record.state.attempt,
      { kind: "event", event: capacityGrantToTicketEvent(required(slotGrant)) }
    );
    expect(afterGrant.record.state.kind).toBe("fixing");
    expect(
      afterGrant.emittedCommands.some((c) => c.kind === "push_branch")
    ).toBe(true);
    expect(
      afterGrant.emittedCommands.some((c) => c.kind === "start_sandbox")
    ).toBe(false);
  });

  it("uses everDispatched so retryable failures retired before re-dispatch still emit stop_agent and collect_capacity", () => {
    const setup = driveToFixingWithStartSandbox({ ticketKey: "EVER-DISP-1" });
    let { record } = setup;
    const sandbox = required(
      record.pendingCommands.find((c) => c.command.kind === "start_sandbox")
    );
    record = markCommandsDispatched(record, [sandbox.command.commandId]);
    ({ record } = applyCommandResult(
      record,
      sandbox.command.commandId,
      sandbox.attempt,
      {
        kind: "event",
        event: { kind: "sandbox_ready" },
        costMicros: asUsdMicros(40_000),
      }
    ));

    const fixer = required(
      record.pendingCommands.find((c) => c.command.kind === "run_fixer")
    );
    record = markCommandsDispatched(record, [fixer.command.commandId]);
    ({ record } = applyCommandResult(
      record,
      fixer.command.commandId,
      fixer.attempt,
      {
        kind: "retryable_error",
        reason: "timeout",
      }
    ));

    const pendingFixer = required(
      record.pendingCommands.find((c) => c.command.kind === "run_fixer")
    );
    expect(pendingFixer.dispatched).toBe(false);
    expect(pendingFixer.everDispatched).toBe(true);

    const ignored = receiveTicketEvent(
      record,
      { kind: "issue_ignored" },
      asDeliveryId("d-ign-1")
    );
    expect(
      ignored.retiredCommands.some(
        (c) => c.commandId === fixer.command.commandId
      )
    ).toBe(true);
    expect(ignored.emittedCommands.some((c) => c.kind === "stop_agent")).toBe(
      true
    );
    const collect = ignored.emittedCommands.find(
      (c) => c.kind === "collect_capacity"
    );
    expect(
      collect?.kind === "collect_capacity" ? collect.priorCostMicros : undefined
    ).toBe(asUsdMicros(40_000));
    expect(
      ignored.emittedCommands.some((c) => c.kind === "release_capacity")
    ).toBe(false);
  });

  it("retires an in-flight start_sandbox with stop_sandbox and collect_capacity instead of stop_agent", () => {
    const setup = driveToFixingWithStartSandbox({
      ticketKey: "ABORT-SANDBOX-1",
    });
    let { record } = setup;
    const sandbox = required(
      record.pendingCommands.find((c) => c.command.kind === "start_sandbox")
    );
    record = markCommandsDispatched(record, [sandbox.command.commandId]);

    const ignored = receiveTicketEvent(
      record,
      { kind: "issue_ignored" },
      asDeliveryId("d-ign-sb")
    );
    expect(ignored.emittedCommands.some((c) => c.kind === "stop_sandbox")).toBe(
      true
    );
    expect(
      ignored.emittedCommands.some((c) => c.kind === "collect_capacity")
    ).toBe(true);
    expect(ignored.emittedCommands.some((c) => c.kind === "stop_agent")).toBe(
      false
    );
  });

  it("bundles sandbox + fixer spend under one reservation and queues slot_and_spend when daily cap only leaves $0.05", () => {
    const tightCap = driveToFixingWithStartSandbox({
      ticketKey: "CAP-TIGHT-1",
      dailySpendMicros: asUsdMicros(100_000),
    });
    expect(tightCap.slotAndSpendRequestedMicros).toBe(
      addUsdMicros(
        DEFAULT_AGENT_COST_ESTIMATES.sandbox,
        DEFAULT_AGENT_COST_ESTIMATES.fixer
      )
    );
    expect(tightCap.record.state.kind).toBe("waiting");
    expect(tightCap.record.state.waitingFor).toBe("slot_and_spend");
    expect(tightCap.capacity.waitingQueue).toHaveLength(1);

    const openCap = driveToFixingWithStartSandbox({
      ticketKey: "CAP-BUNDLED-1",
    });
    let { record } = openCap;
    const sandbox = required(
      record.pendingCommands.find((c) => c.command.kind === "start_sandbox")
    );
    const afterSandbox = applyCommandResult(
      markCommandsDispatched(record, [sandbox.command.commandId]),
      sandbox.command.commandId,
      sandbox.attempt,
      {
        kind: "event",
        event: { kind: "sandbox_ready" },
        costMicros: asUsdMicros(40_000),
      }
    );
    ({ record } = afterSandbox);
    expect(
      afterSandbox.emittedCommands.some((c) => c.kind === "settle_capacity")
    ).toBe(false);
    const fixer = record.pendingCommands.find(
      (c) => c.command.kind === "run_fixer"
    );
    expect(fixer?.command.kind).toBe("run_fixer");
    if (
      sandbox.command.kind === "start_sandbox" &&
      fixer?.command.kind === "run_fixer"
    ) {
      expect(fixer.command.reservationId).toBe(sandbox.command.reservationId);
    }

    const afterFixer = applyCommandResult(
      markCommandsDispatched(record, [required(fixer).command.commandId]),
      required(fixer).command.commandId,
      required(fixer).attempt,
      {
        kind: "event",
        event: { kind: "change_submitted", commitSha: "sha-bundle" },
        costMicros: asUsdMicros(500_000),
      }
    );
    const settle = afterFixer.emittedCommands.find(
      (c) => c.kind === "settle_capacity"
    );
    expect(
      settle?.kind === "settle_capacity" ? settle.actualMicros : undefined
    ).toBe(asUsdMicros(540_000));
    expect(afterFixer.record.totalSpendMicros).toBe(asUsdMicros(590_000));
  });

  it("keeps pending delete_branch when pr_closed arrives in abandoned and replays note_issue after reported -> resolved", () => {
    const setup = driveToFixingWithStartSandbox({ ticketKey: "ABN-KEEP-1" });
    let { record } = setup;
    ({ record } = receiveTicketEvent(
      record,
      { kind: "issue_ignored" },
      asDeliveryId("d-abn-first")
    ));
    // Also verify when state has branch in abandoned and receives late pr_closed webhook.
    const abandonedWithBranch: TicketRecord = {
      ...record,
      pendingCommands: [
        {
          command: {
            kind: "delete_branch",
            commandId: asCommandId("ABN-KEEP-1:1:delete_branch:99"),
            ticketKey: asTicketKey("ABN-KEEP-1"),
          },
          attempt: 1,
          dispatched: false,
          everDispatched: false,
          retries: 0,
        },
      ],
    };
    const lateClose = receiveTicketEvent(
      abandonedWithBranch,
      { kind: "pr_closed" },
      asDeliveryId("d-late-close")
    );
    expect(lateClose.retiredCommands).toHaveLength(0);
    expect(
      lateClose.record.pendingCommands.some(
        (c) => c.command.kind === "delete_branch"
      )
    ).toBe(true);

    // Blocker 6: note_issue fails after reported -> resolved must replay note_issue on resume.
    let noteRec = createTicketRecord(asTicketKey("NOTE-RES-1"));
    noteRec = receiveTicketEvent(
      noteRec,
      { kind: "assigned" },
      asDeliveryId("n-1")
    ).record;
    const req = required(
      noteRec.pendingCommands.find((c) => c.command.kind === "request_capacity")
    );
    if (req.command.kind !== "request_capacity") {
      throw new Error("Expected request_capacity");
    }
    const cap = capacityMachine.transition(
      createCapacityState(
        { reviewSlots: 1, dailySpendMicros: asUsdMicros(5_000_000) },
        "2026-12-06"
      ),
      toCapacityRequestEvent(req.command)
    );
    noteRec = applyCommandResult(
      markCommandsDispatched(noteRec, [req.command.commandId]),
      req.command.commandId,
      req.attempt,
      {
        kind: "event",
        event: capacityGrantToTicketEvent(required(cap.commands[0])),
      }
    ).record;
    const gatherN = required(
      noteRec.pendingCommands.find((c) => c.command.kind === "gather_evidence")
    );
    noteRec = applyCommandResult(
      markCommandsDispatched(noteRec, [gatherN.command.commandId]),
      gatherN.command.commandId,
      gatherN.attempt,
      { kind: "ack" }
    ).record;
    const triager = required(
      noteRec.pendingCommands.find((c) => c.command.kind === "run_triager")
    );
    noteRec = applyCommandResult(
      markCommandsDispatched(noteRec, [triager.command.commandId]),
      triager.command.commandId,
      triager.attempt,
      {
        kind: "event",
        event: {
          kind: "triaged",
          verdict: "report",
          summary: "Report findings",
          findings: "Root cause",
        },
        costMicros: asUsdMicros(20_000),
      }
    ).record;
    const noteCmd = required(
      noteRec.pendingCommands.find((c) => c.command.kind === "note_issue")
    );
    noteRec = receiveTicketEvent(
      noteRec,
      { kind: "issue_resolved" },
      asDeliveryId("n-2")
    ).record;
    expect(noteRec.state.kind).toBe("resolved");
    noteRec = applyCommandResult(
      markCommandsDispatched(noteRec, [noteCmd.command.commandId]),
      noteCmd.command.commandId,
      noteCmd.attempt,
      { kind: "needs_you_error", reason: "403 note forbidden" }
    ).record;
    expect(noteRec.state.kind).toBe("stuck");
    const resumedNote = receiveTicketEvent(
      noteRec,
      { kind: "assigned", comment: "Permissions fixed" },
      asDeliveryId("n-3")
    );
    expect(resumedNote.record.state.kind).toBe("resolved");
    expect(resumedNote.emittedCommands).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "note_issue",
          commandId: noteCmd.command.commandId,
          body: "Root cause",
        }),
      ])
    );
  });

  it("resuming immediately before save_stuck push finishes still pushes and awaits pushed before starting reviewer", () => {
    const setup = driveToFixingWithStartSandbox({
      ticketKey: "IMMED-SAVE-1",
      budgetLimitMicros: asUsdMicros(500_000),
    });
    let { record } = setup;
    const sandbox = required(
      record.pendingCommands.find((c) => c.command.kind === "start_sandbox")
    );
    record = markCommandsDispatched(record, [sandbox.command.commandId]);
    ({ record } = applyCommandResult(
      record,
      sandbox.command.commandId,
      sandbox.attempt,
      {
        kind: "event",
        event: { kind: "sandbox_ready" },
        costMicros: asUsdMicros(40_000),
      }
    ));

    const fixer = required(
      record.pendingCommands.find((c) => c.command.kind === "run_fixer")
    );
    const budgetPause = applyCommandResult(
      markCommandsDispatched(record, [fixer.command.commandId]),
      fixer.command.commandId,
      fixer.attempt,
      {
        kind: "event",
        event: { kind: "change_submitted", commitSha: "sha-first" },
        costMicros: asUsdMicros(500_000),
      }
    );
    ({ record } = budgetPause);
    expect(record.state.kind).toBe("stuck");
    expect(record.state.hasBranch).toBe(false);
    expect(
      record.pendingCommands.some((c) => c.command.kind === "push_branch")
    ).toBe(true);

    let cap = setup.capacity;
    const relSlot = budgetPause.emittedCommands.find(
      (c) => c.kind === "release_slot"
    );
    if (relSlot?.kind === "release_slot") {
      cap = capacityMachine.transition(cap, {
        kind: "release_slot",
        slotGrantId: relSlot.slotGrantId,
      }).next;
    }

    // Immediate human resume before save_stuck push executes or finishes.
    const resumed = receiveTicketEvent(
      record,
      { kind: "issue_commented", comment: "Keep going" },
      asDeliveryId("imm-1")
    );
    expect(resumed.record.state.kind).toBe("waiting");
    const slotReq = resumed.emittedCommands.find(
      (c) => c.kind === "request_capacity"
    );
    expect(slotReq?.kind).toBe("request_capacity");
    if (slotReq?.kind !== "request_capacity") {
      throw new Error("Expected slot request on resume");
    }
    const grant = required(
      capacityMachine.transition(cap, toCapacityRequestEvent(slotReq))
        .commands[0]
    );
    const afterSlot = applyCommandResult(
      markCommandsDispatched(resumed.record, [slotReq.commandId]),
      slotReq.commandId,
      resumed.record.state.attempt,
      { kind: "event", event: capacityGrantToTicketEvent(grant) }
    );
    expect(afterSlot.record.state.kind).toBe("fixing");
    expect(
      afterSlot.emittedCommands.some((c) => c.kind === "push_branch")
    ).toBe(true);
    expect(
      afterSlot.emittedCommands.some((c) => c.kind === "run_reviewer")
    ).toBe(false);

    const pushCmd = required(
      afterSlot.record.pendingCommands.find(
        (c) => c.command.kind === "push_branch"
      )
    );
    const afterPush = applyCommandResult(
      markCommandsDispatched(afterSlot.record, [pushCmd.command.commandId]),
      pushCmd.command.commandId,
      pushCmd.attempt,
      { kind: "event", event: { kind: "pushed" } }
    );
    expect(afterPush.record.state.hasBranch).toBe(true);
    expect(afterPush.record.state.kind).toBe("waiting");
    const reviewRequest = required(
      afterPush.emittedCommands.find((c) => c.kind === "request_capacity")
    );
    const reviewGrant = required(
      capacityMachine.transition(cap, toCapacityRequestEvent(reviewRequest))
        .commands[0]
    );
    const reviewing = receiveTicketEvent(
      afterPush.record,
      capacityGrantToTicketEvent(reviewGrant)
    );
    expect(reviewing.emittedCommands).toContainEqual(
      expect.objectContaining({ kind: "run_reviewer", hint: "Keep going" })
    );
  });

  it("preserves run_fixer and review feedback when push_branch(save_stuck) fails after reviewer_sent_back at budget limit", () => {
    const setup = driveToFixingWithStartSandbox({
      ticketKey: "SB-FAIL-1",
      budgetLimitMicros: asUsdMicros(750_000),
    });
    let { record } = setup;
    let cap = setup.capacity;

    const grantWaiting = (rec: TicketRecord) => {
      const req = required(
        rec.pendingCommands.find((c) => c.command.kind === "request_capacity")
      );
      if (req.command.kind !== "request_capacity") {
        throw new Error("Expected request_capacity");
      }
      const capStep = capacityMachine.transition(
        cap,
        toCapacityRequestEvent(req.command)
      );
      cap = capStep.next;
      return applyCommandResult(
        markCommandsDispatched(rec, [req.command.commandId]),
        req.command.commandId,
        req.attempt,
        {
          kind: "event",
          event: capacityGrantToTicketEvent(required(capStep.commands[0])),
        }
      ).record;
    };

    const settleAll = (rec: TicketRecord) => {
      let cur = rec;
      for (const item of cur.pendingCommands) {
        if (item.command.kind === "settle_capacity") {
          cap = capacityMachine.transition(cap, {
            kind: "settle",
            requestId: item.command.reservationId,
            actualMicros: item.command.actualMicros,
          }).next;
          cur = applyCommandResult(
            markCommandsDispatched(cur, [item.command.commandId]),
            item.command.commandId,
            item.attempt,
            { kind: "ack" }
          ).record;
        }
      }
      return cur;
    };

    const sandbox = required(
      record.pendingCommands.find((c) => c.command.kind === "start_sandbox")
    );
    ({ record } = applyCommandResult(
      markCommandsDispatched(record, [sandbox.command.commandId]),
      sandbox.command.commandId,
      sandbox.attempt,
      {
        kind: "event",
        event: { kind: "sandbox_ready" },
        costMicros: asUsdMicros(40_000),
      }
    ));

    const fixer = required(
      record.pendingCommands.find((c) => c.command.kind === "run_fixer")
    );
    record = settleAll(
      applyCommandResult(
        markCommandsDispatched(record, [fixer.command.commandId]),
        fixer.command.commandId,
        fixer.attempt,
        {
          kind: "event",
          event: { kind: "change_submitted", commitSha: "sha-r1" },
          costMicros: asUsdMicros(500_000),
        }
      ).record
    );

    const push1 = required(
      record.pendingCommands.find((c) => c.command.kind === "push_branch")
    );
    record = grantWaiting(
      applyCommandResult(
        markCommandsDispatched(record, [push1.command.commandId]),
        push1.command.commandId,
        push1.attempt,
        { kind: "event", event: { kind: "pushed" } }
      ).record
    );

    const reviewer1 = required(
      record.pendingCommands.find((c) => c.command.kind === "run_reviewer")
    );
    const revSentBack = applyCommandResult(
      markCommandsDispatched(record, [reviewer1.command.commandId]),
      reviewer1.command.commandId,
      reviewer1.attempt,
      {
        kind: "event",
        event: { kind: "reviewer_sent_back", review: "Handle null cursor" },
        costMicros: asUsdMicros(200_000),
      }
    );
    record = settleAll(revSentBack.record);
    expect(record.state.kind).toBe("stuck");

    const rel = revSentBack.emittedCommands.find(
      (c) => c.kind === "release_slot"
    );
    if (rel?.kind === "release_slot") {
      cap = capacityMachine.transition(cap, {
        kind: "release_slot",
        slotGrantId: rel.slotGrantId,
      }).next;
    }

    const savePush = required(
      record.pendingCommands.find((c) => c.command.kind === "push_branch")
    );
    ({ record } = applyCommandResult(
      markCommandsDispatched(record, [savePush.command.commandId]),
      savePush.command.commandId,
      savePush.attempt,
      { kind: "needs_you_error", reason: "401 push token expired" }
    ));

    const resumed = grantWaiting(
      receiveTicketEvent(
        record,
        { kind: "issue_commented", comment: "Please address feedback" },
        asDeliveryId("sb-fail-res")
      ).record
    );
    const pushRetry = required(
      resumed.pendingCommands.find((c) => c.command.kind === "push_branch")
    );
    const afterPushRetry = grantWaiting(
      applyCommandResult(
        markCommandsDispatched(resumed, [pushRetry.command.commandId]),
        pushRetry.command.commandId,
        pushRetry.attempt,
        { kind: "event", event: { kind: "pushed" } }
      ).record
    );

    const nextFixer = afterPushRetry.pendingCommands.find(
      (c) => c.command.kind === "run_fixer"
    );
    expect(nextFixer?.command.kind).toBe("run_fixer");
    if (nextFixer?.command.kind === "run_fixer") {
      expect(nextFixer.command.review).toBe("Handle null cursor");
    }
    expect(
      afterPushRetry.pendingCommands.some(
        (c) => c.command.kind === "run_reviewer"
      )
    ).toBe(false);
  });

  it("emits stop_sandbox and collect_capacity without settling $0 when dispatched start_sandbox exhausts MAX_COMMAND_RETRIES", () => {
    const setup = driveToFixingWithStartSandbox({ ticketKey: "EXH-SB-1" });
    let { record } = setup;
    let cap = setup.capacity;
    const sandbox = required(
      record.pendingCommands.find((c) => c.command.kind === "start_sandbox")
    );
    if (sandbox.command.kind !== "start_sandbox") {
      throw new Error("Expected start_sandbox");
    }

    let finalStep = applyCommandResult(
      record,
      sandbox.command.commandId,
      sandbox.attempt,
      {
        kind: "ack",
      }
    );
    for (let i = 0; i < MAX_COMMAND_RETRIES; i += 1) {
      record = markCommandsDispatched(record, [sandbox.command.commandId]);
      finalStep = applyCommandResult(
        record,
        sandbox.command.commandId,
        sandbox.attempt,
        {
          kind: "retryable_error",
          reason: "504 sandbox timeout",
        }
      );
      ({ record } = finalStep);
    }

    expect(record.state.kind).toBe("stuck");
    expect(
      finalStep.emittedCommands.some((c) => c.kind === "stop_sandbox")
    ).toBe(true);
    const collect = finalStep.emittedCommands.find(
      (c) => c.kind === "collect_capacity"
    );
    expect(collect?.kind).toBe("collect_capacity");
    expect(
      finalStep.emittedCommands.some((c) => c.kind === "settle_capacity")
    ).toBe(false);

    if (collect?.kind === "collect_capacity") {
      const settled = applyCommandResult(
        markCommandsDispatched(record, [collect.commandId]),
        collect.commandId,
        record.state.attempt,
        {
          kind: "collect_result",
          finished: true,
          costMicros: asUsdMicros(45_000),
        }
      );
      const settleCmd = settled.emittedCommands.find(
        (c) => c.kind === "settle_capacity"
      );
      expect(
        settleCmd?.kind === "settle_capacity"
          ? settleCmd.actualMicros
          : undefined
      ).toBe(asUsdMicros(45_000));
      if (settleCmd?.kind === "settle_capacity") {
        cap = capacityMachine.transition(cap, {
          kind: "settle",
          requestId: settleCmd.reservationId,
          actualMicros: settleCmd.actualMicros,
        }).next;
        expect(cap.spentTodayMicros).toBe(settled.record.totalSpendMicros);
      }
    }
  });

  it("defers reassignment until abandoned cleanup finishes and preserves pending delete_branch across close_pr stuck/resume", () => {
    // 1. Reassigning abandoned before stop_sandbox finishes waits for stop_sandbox ack.
    const setup1 = driveToFixingWithStartSandbox({
      ticketKey: "CLEAN-QUEUE-1",
    });
    let rec1 = setup1.record;
    const sb1 = required(
      rec1.pendingCommands.find((c) => c.command.kind === "start_sandbox")
    );
    rec1 = applyCommandResult(
      markCommandsDispatched(rec1, [sb1.command.commandId]),
      sb1.command.commandId,
      sb1.attempt,
      {
        kind: "event",
        event: { kind: "sandbox_ready" },
        costMicros: asUsdMicros(40_000),
      }
    ).record;
    rec1 = receiveTicketEvent(
      rec1,
      { kind: "issue_ignored" },
      asDeliveryId("cq-ign")
    ).record;
    const stopCmd = required(
      rec1.pendingCommands.find((c) => c.command.kind === "stop_sandbox")
    );
    expect(stopCmd).toBeDefined();

    const earlyAssign = receiveTicketEvent(
      rec1,
      { kind: "assigned" },
      asDeliveryId("cq-reassign")
    );
    expect(earlyAssign.record.state.kind).toBe("abandoned");
    expect(earlyAssign.record.state.attempt).toBe(1);
    expect(
      earlyAssign.record.pendingCommands.some(
        (c) => c.command.commandId === stopCmd.command.commandId
      )
    ).toBe(true);

    const afterStopAck = applyCommandResult(
      markCommandsDispatched(earlyAssign.record, [stopCmd.command.commandId]),
      stopCmd.command.commandId,
      1,
      { kind: "ack" }
    );
    expect(afterStopAck.record.state.kind).toBe("waiting");
    expect(afterStopAck.record.state.attempt).toBe(2);
    expect(
      afterStopAck.emittedCommands.some((c) => c.kind === "request_capacity")
    ).toBe(true);

    // 2. close_pr fails while delete_branch is pending -> stuck preserves both, resume replays both.
    let rec2 = createTicketRecord(asTicketKey("CLEAN-STUCK-1"));
    rec2 = receiveTicketEvent(
      rec2,
      { kind: "assigned" },
      asDeliveryId("cs-1")
    ).record;
    const triReq = required(
      rec2.pendingCommands.find((c) => c.command.kind === "request_capacity")
    );
    if (triReq.command.kind !== "request_capacity") {
      throw new Error("Expected triage request");
    }
    const cap2 = capacityMachine.transition(
      createCapacityState(
        { reviewSlots: 2, dailySpendMicros: asUsdMicros(5_000_000) },
        "2026-12-06"
      ),
      toCapacityRequestEvent(triReq.command)
    );
    rec2 = applyCommandResult(
      markCommandsDispatched(rec2, [triReq.command.commandId]),
      triReq.command.commandId,
      triReq.attempt,
      {
        kind: "event",
        event: capacityGrantToTicketEvent(required(cap2.commands[0])),
      }
    ).record;
    const gather2 = required(
      rec2.pendingCommands.find((c) => c.command.kind === "gather_evidence")
    );
    rec2 = applyCommandResult(
      markCommandsDispatched(rec2, [gather2.command.commandId]),
      gather2.command.commandId,
      gather2.attempt,
      { kind: "ack" }
    ).record;
    const tri2 = required(
      rec2.pendingCommands.find((c) => c.command.kind === "run_triager")
    );
    rec2 = applyCommandResult(
      markCommandsDispatched(rec2, [tri2.command.commandId]),
      tri2.command.commandId,
      tri2.attempt,
      {
        kind: "event",
        event: { kind: "triaged", verdict: "fix", summary: "fix" },
        costMicros: asUsdMicros(50_000),
      }
    ).record;
    const slotReq2 = required(
      rec2.pendingCommands.find((c) => c.command.kind === "request_capacity")
    );
    if (slotReq2.command.kind !== "request_capacity") {
      throw new Error("Expected slot request");
    }
    const cap2b = capacityMachine.transition(
      cap2.next,
      toCapacityRequestEvent(slotReq2.command)
    );
    rec2 = applyCommandResult(
      markCommandsDispatched(rec2, [slotReq2.command.commandId]),
      slotReq2.command.commandId,
      slotReq2.attempt,
      {
        kind: "event",
        event: capacityGrantToTicketEvent(required(cap2b.commands[0])),
      }
    ).record;
    rec2 = {
      ...rec2,
      state: {
        ...rec2.state,
        kind: "pr_open",
        hasOpenPr: true,
        hasBranch: true,
        prNumber: 12,
        sandboxActive: false,
      },
      pendingCommands: [],
    };
    rec2 = receiveTicketEvent(
      rec2,
      { kind: "issue_ignored" },
      asDeliveryId("cs-ign")
    ).record;
    const closeCmd = required(
      rec2.pendingCommands.find((c) => c.command.kind === "close_pr")
    );
    const delCmd = required(
      rec2.pendingCommands.find((c) => c.command.kind === "delete_branch")
    );
    rec2 = applyCommandResult(
      markCommandsDispatched(rec2, [closeCmd.command.commandId]),
      closeCmd.command.commandId,
      closeCmd.attempt,
      { kind: "needs_you_error", reason: "403 cannot close PR" }
    ).record;
    expect(rec2.state.kind).toBe("stuck");

    const resumed = receiveTicketEvent(
      rec2,
      { kind: "assigned", comment: "Permissions restored" },
      asDeliveryId("cs-res")
    );
    expect(resumed.record.state.kind).toBe("abandoned");
    expect(resumed.emittedCommands).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "close_pr",
          commandId: closeCmd.command.commandId,
        }),
        expect.objectContaining({
          kind: "delete_branch",
          commandId: delCmd.command.commandId,
        }),
      ])
    );
  });

  it("schedules delete_branch after stop_sandbox when abandoning during a dispatched first push", () => {
    const setup = driveToFixingWithStartSandbox({
      ticketKey: "ABANDON-PUSH-1",
    });
    let { record } = setup;
    const sandbox = required(
      record.pendingCommands.find((c) => c.command.kind === "start_sandbox")
    );
    ({ record } = applyCommandResult(
      markCommandsDispatched(record, [sandbox.command.commandId]),
      sandbox.command.commandId,
      sandbox.attempt,
      {
        kind: "event",
        event: { kind: "sandbox_ready" },
        costMicros: asUsdMicros(40_000),
      }
    ));
    const fixer = required(
      record.pendingCommands.find((c) => c.command.kind === "run_fixer")
    );
    ({ record } = applyCommandResult(
      markCommandsDispatched(record, [fixer.command.commandId]),
      fixer.command.commandId,
      fixer.attempt,
      {
        kind: "event",
        event: { kind: "change_submitted", commitSha: "sha-in-flight" },
        costMicros: asUsdMicros(200_000),
      }
    ));
    const push = required(
      record.pendingCommands.find((c) => c.command.kind === "push_branch")
    );
    record = markCommandsDispatched(record, [push.command.commandId]);
    expect(record.state.hasBranch).toBe(false);

    const ignored = receiveTicketEvent(
      record,
      { kind: "issue_ignored" },
      asDeliveryId("ap-ign")
    );
    expect(ignored.record.state.kind).toBe("abandoned");
    const stopIdx = ignored.emittedCommands.findIndex(
      (c) => c.kind === "stop_sandbox"
    );
    const delIdx = ignored.emittedCommands.findIndex(
      (c) => c.kind === "delete_branch"
    );
    expect(stopIdx).toBeGreaterThanOrEqual(0);
    expect(delIdx).toBeGreaterThan(stopIdx);
  });

  it("ignores delayed or mismatched PR webhooks and rejects wrong-repo forge webhooks at intake", () => {
    const setup = driveToFixingWithStartSandbox({ ticketKey: "STALE-PR-1" });
    const delayedClose = receiveTicketEvent(
      setup.record,
      { kind: "pr_closed", prNumber: 7, repo: "sergical/skill-studio" },
      asDeliveryId("sp-close")
    );
    expect(delayedClose.record.state.kind).toBe("fixing");
    expect(delayedClose.emittedCommands).toHaveLength(0);

    const openPrState: TicketRecord = {
      ...setup.record,
      state: {
        ...setup.record.state,
        kind: "pr_open",
        hasOpenPr: true,
        prNumber: 9,
        retiredPrKeys: ["sergical/skill-studio:7"],
        targetRepo: "sergical/skill-studio",
      },
    };
    expect(
      receiveTicketEvent(
        openPrState,
        { kind: "pr_merged", prNumber: 7, repo: "sergical/skill-studio" },
        asDeliveryId("sp-retired")
      ).record.state.kind
    ).toBe("pr_open");
    expect(
      receiveTicketEvent(
        openPrState,
        { kind: "pr_merged", prNumber: 9, repo: "other/repo" },
        asDeliveryId("sp-repo")
      ).record.state.kind
    ).toBe("pr_open");
    expect(
      planReconcileEvents(openPrState.state, {
        issueStatus: "unresolved",
        prStatus: "merged",
        prNumber: 7,
        repo: "sergical/skill-studio",
      })
    ).toEqual([]);

    const wrongRepoIntake = intakeWebhook({
      setupState: { kind: "ready" },
      stage: "prod",
      configuredProjects: ["skill-studio-api"],
      knownTickets: {
        "STALE-PR-1": { kind: "pr_open", repo: "sergical/skill-studio" },
      },
      ticketKeyByBranch: {
        "factory/STALE-PR-1": asTicketKey("STALE-PR-1"),
      },
      webhook: {
        from: "forge",
        payload: {
          kind: "pr_merged",
          deliveryId: asDeliveryId("gh-wrong-repo"),
          branch: "factory/STALE-PR-1",
          prNumber: 9,
          repo: "fork/unrelated",
        },
      },
    });
    expect(wrongRepoIntake).toEqual({
      kind: "drop",
      deliveryId: asDeliveryId("gh-wrong-repo"),
      reason: "wrong_repo",
    });
  });

  it("preserves the exact note_issue idempotency key across MAX_COMMAND_RETRIES timeouts and human resume", () => {
    let record = createTicketRecord(asTicketKey("NOTE-IDEM-1"));
    ({ record } = receiveTicketEvent(
      record,
      { kind: "assigned" },
      asDeliveryId("ni-1")
    ));
    const req = required(
      record.pendingCommands.find((c) => c.command.kind === "request_capacity")
    );
    if (req.command.kind !== "request_capacity") {
      throw new Error("Expected request_capacity");
    }
    const cap = capacityMachine.transition(
      createCapacityState(
        { reviewSlots: 1, dailySpendMicros: asUsdMicros(5_000_000) },
        "2026-12-06"
      ),
      toCapacityRequestEvent(req.command)
    );
    ({ record } = applyCommandResult(
      markCommandsDispatched(record, [req.command.commandId]),
      req.command.commandId,
      req.attempt,
      {
        kind: "event",
        event: capacityGrantToTicketEvent(required(cap.commands[0])),
      }
    ));
    const gatherI = required(
      record.pendingCommands.find((c) => c.command.kind === "gather_evidence")
    );
    ({ record } = applyCommandResult(
      markCommandsDispatched(record, [gatherI.command.commandId]),
      gatherI.command.commandId,
      gatherI.attempt,
      { kind: "ack" }
    ));
    const tri = required(
      record.pendingCommands.find((c) => c.command.kind === "run_triager")
    );
    ({ record } = applyCommandResult(
      markCommandsDispatched(record, [tri.command.commandId]),
      tri.command.commandId,
      tri.attempt,
      {
        kind: "event",
        event: {
          kind: "triaged",
          verdict: "report",
          summary: "Report",
          findings: "Root cause",
        },
        costMicros: asUsdMicros(20_000),
      }
    ));
    const noteCmd = required(
      record.pendingCommands.find((c) => c.command.kind === "note_issue")
    );
    const originalNoteId = noteCmd.command.commandId;
    for (let i = 0; i < MAX_COMMAND_RETRIES; i += 1) {
      record = markCommandsDispatched(record, [originalNoteId]);
      ({ record } = applyCommandResult(
        record,
        originalNoteId,
        noteCmd.attempt,
        {
          kind: "retryable_error",
          reason: "502 reply lost",
        }
      ));
    }
    expect(record.state.kind).toBe("stuck");
    const resumed = receiveTicketEvent(
      record,
      { kind: "assigned", comment: "Retry note" },
      asDeliveryId("ni-2")
    );
    const replayedNote = resumed.emittedCommands.find(
      (c) => c.kind === "note_issue"
    );
    expect(replayedNote?.commandId).toBe(originalNoteId);
  });

  it("assigns distinct push IDs for resumed save-push and subsequent fixer round commit", () => {
    const setup = driveToFixingWithStartSandbox({
      ticketKey: "PUSH-UNIQ-1",
      budgetLimitMicros: asUsdMicros(750_000),
    });
    let { record } = setup;
    let cap = setup.capacity;

    const grantNext = (rec: TicketRecord) => {
      const req = required(
        rec.pendingCommands.find((c) => c.command.kind === "request_capacity")
      );
      if (req.command.kind !== "request_capacity") {
        throw new Error("Expected request_capacity");
      }
      const step = capacityMachine.transition(
        cap,
        toCapacityRequestEvent(req.command)
      );
      cap = step.next;
      return applyCommandResult(
        markCommandsDispatched(rec, [req.command.commandId]),
        req.command.commandId,
        req.attempt,
        {
          kind: "event",
          event: capacityGrantToTicketEvent(required(step.commands[0])),
        }
      ).record;
    };
    const settlePending = (rec: TicketRecord) => {
      let cur = rec;
      for (const item of cur.pendingCommands) {
        if (item.command.kind === "settle_capacity") {
          cap = capacityMachine.transition(cap, {
            kind: "settle",
            requestId: item.command.reservationId,
            actualMicros: item.command.actualMicros,
          }).next;
          cur = applyCommandResult(
            markCommandsDispatched(cur, [item.command.commandId]),
            item.command.commandId,
            item.attempt,
            { kind: "ack" }
          ).record;
        }
      }
      return cur;
    };

    const sb = required(
      record.pendingCommands.find((c) => c.command.kind === "start_sandbox")
    );
    ({ record } = applyCommandResult(
      markCommandsDispatched(record, [sb.command.commandId]),
      sb.command.commandId,
      sb.attempt,
      {
        kind: "event",
        event: { kind: "sandbox_ready" },
        costMicros: asUsdMicros(40_000),
      }
    ));
    const f1 = required(
      record.pendingCommands.find((c) => c.command.kind === "run_fixer")
    );
    record = settlePending(
      applyCommandResult(
        markCommandsDispatched(record, [f1.command.commandId]),
        f1.command.commandId,
        f1.attempt,
        {
          kind: "event",
          event: { kind: "change_submitted", commitSha: "sha-old" },
          costMicros: asUsdMicros(500_000),
        }
      ).record
    );
    const p1 = required(
      record.pendingCommands.find((c) => c.command.kind === "push_branch")
    );
    record = grantNext(
      applyCommandResult(
        markCommandsDispatched(record, [p1.command.commandId]),
        p1.command.commandId,
        p1.attempt,
        { kind: "event", event: { kind: "pushed" } }
      ).record
    );
    const rev1 = required(
      record.pendingCommands.find((c) => c.command.kind === "run_reviewer")
    );
    const revHitBudget = applyCommandResult(
      markCommandsDispatched(record, [rev1.command.commandId]),
      rev1.command.commandId,
      rev1.attempt,
      {
        kind: "event",
        event: { kind: "reviewer_sent_back", review: "Handle empty input" },
        costMicros: asUsdMicros(200_000),
      }
    );
    record = settlePending(revHitBudget.record);
    const rel = revHitBudget.emittedCommands.find(
      (c) => c.kind === "release_slot"
    );
    if (rel?.kind === "release_slot") {
      cap = capacityMachine.transition(cap, {
        kind: "release_slot",
        slotGrantId: rel.slotGrantId,
      }).next;
    }

    const savePush = required(
      record.pendingCommands.find((c) => c.command.kind === "push_branch")
    );
    ({ record } = applyCommandResult(
      markCommandsDispatched(record, [savePush.command.commandId]),
      savePush.command.commandId,
      savePush.attempt,
      { kind: "needs_you_error", reason: "401 push auth failed" }
    ));

    record = grantNext(
      receiveTicketEvent(
        record,
        { kind: "issue_commented", comment: "Try again" },
        asDeliveryId("pu-1")
      ).record
    );
    const resumedPush = required(
      record.pendingCommands.find((c) => c.command.kind === "push_branch")
    );
    record = grantNext(
      applyCommandResult(
        markCommandsDispatched(record, [resumedPush.command.commandId]),
        resumedPush.command.commandId,
        resumedPush.attempt,
        { kind: "event", event: { kind: "pushed" } }
      ).record
    );
    const f2 = required(
      record.pendingCommands.find((c) => c.command.kind === "run_fixer")
    );
    record = settlePending(
      applyCommandResult(
        markCommandsDispatched(record, [f2.command.commandId]),
        f2.command.commandId,
        f2.attempt,
        {
          kind: "event",
          event: { kind: "change_submitted", commitSha: "sha-new" },
          costMicros: asUsdMicros(100_000),
        }
      ).record
    );
    const nextPush = required(
      record.pendingCommands.find((c) => c.command.kind === "push_branch")
    );
    expect(nextPush.command.commandId).not.toBe(resumedPush.command.commandId);
    expect(
      applyCommandResult(
        record,
        resumedPush.command.commandId,
        resumedPush.attempt,
        {
          kind: "event",
          event: { kind: "pushed" },
        }
      ).applied
    ).toBe(false);
  });

  it("records PR identity on early changes_requested and delays start_sandbox until stop_sandbox acks", () => {
    const setup = driveToFixingWithStartSandbox({ ticketKey: "EARLY-FB-1" });
    let { record } = setup;
    let cap = setup.capacity;
    let sandboxStops = 0;

    // 1. Early changes_requested before open_pr ack establishes PR #12 and repo.
    const pendingOpenRecord: TicketRecord = {
      ...record,
      state: {
        ...record.state,
        kind: "pr_open",
        hasOpenPr: false,
        sandboxActive: false,
        targetRepo: "sergical/skill-studio",
      },
      pendingCommands: [
        {
          command: {
            kind: "open_pr",
            commandId: asCommandId("EARLY-FB-1:a1:open_pr:5"),
            ticketKey: asTicketKey("EARLY-FB-1"),
            prTitle: "Fix",
            prSummary: "Done",
          },
          attempt: 1,
          dispatched: true,
          everDispatched: true,
          retries: 0,
        },
        {
          command: {
            kind: "stop_sandbox",
            commandId: asCommandId("EARLY-FB-1:a1:stop_sandbox:6"),
            ticketKey: asTicketKey("EARLY-FB-1"),
          },
          attempt: 1,
          dispatched: false,
          everDispatched: false,
          retries: 0,
        },
      ],
    };

    const fb = receiveTicketEvent(
      pendingOpenRecord,
      {
        kind: "changes_requested",
        comment: "Update test",
        prNumber: 12,
        repo: "sergical/skill-studio",
      },
      asDeliveryId("ef-1")
    );
    expect(fb.record.state.hasOpenPr).toBe(true);
    expect(fb.record.state.prNumber).toBe(12);
    ({ record } = fb);

    // 2. Grant capacity while stop_sandbox is STILL pending -> delays start_sandbox!
    const req = required(
      record.pendingCommands.find((c) => c.command.kind === "request_capacity")
    );
    if (req.command.kind !== "request_capacity") {
      throw new Error("Expected capacity request");
    }
    const granted = capacityMachine.transition(
      cap,
      toCapacityRequestEvent(req.command)
    );
    cap = granted.next;
    const heldStep = applyCommandResult(
      markCommandsDispatched(record, [req.command.commandId]),
      req.command.commandId,
      req.attempt,
      {
        kind: "event",
        event: capacityGrantToTicketEvent(required(granted.commands[0])),
      }
    );
    expect(
      heldStep.emittedCommands.some((c) => c.kind === "start_sandbox")
    ).toBe(false);
    expect(
      heldStep.record.pendingCommands.some(
        (c) => c.command.kind === "stop_sandbox"
      )
    ).toBe(true);

    // 2a. Merge while held in waiting releases the queued spend reservation and merges cleanly!
    const merged = receiveTicketEvent(
      heldStep.record,
      { kind: "pr_merged", prNumber: 12, repo: "sergical/skill-studio" },
      asDeliveryId("ef-merge")
    );
    expect(merged.record.state.kind).toBe("merged");
    expect(
      merged.emittedCommands.some((c) => c.kind === "release_capacity")
    ).toBe(true);

    // 2b. Or draining stop_sandbox releases start_sandbox in sequence!
    const stopCmd = required(
      heldStep.record.pendingCommands.find(
        (c) => c.command.kind === "stop_sandbox"
      )
    );
    const ackedStop = applyCommandResult(
      markCommandsDispatched(heldStep.record, [stopCmd.command.commandId]),
      stopCmd.command.commandId,
      stopCmd.attempt,
      { kind: "ack" }
    );
    sandboxStops += 1;
    expect(sandboxStops).toBe(1);
    expect(ackedStop.record.state.kind).toBe("fixing");
    expect(
      ackedStop.emittedCommands.some((c) => c.kind === "start_sandbox")
    ).toBe(true);
  });

  it("resumes failed stop_sandbox without duplicate open_pr and preserves deferred stop_sandbox across slot wait", () => {
    const base = createTicketRecord(asTicketKey("STOP-SB-1"));
    const stuckAfterOpen: TicketRecord = {
      ...base,
      state: {
        ...base.state,
        kind: "pr_open",
        attempt: 1,
        hasOpenPr: true,
        prNumber: 3,
        hasSlot: true,
        slotGrantId: asCapacityRequestId("EARLY:slot"),
      },
      pendingCommands: [
        {
          command: {
            kind: "stop_sandbox",
            commandId: asCommandId("STOP-SB-1:a1:stop_sandbox:4"),
            ticketKey: asTicketKey("STOP-SB-1"),
          },
          attempt: 1,
          dispatched: true,
          everDispatched: true,
          retries: 0,
        },
      ],
    };
    const stopFail = applyCommandResult(
      stuckAfterOpen,
      asCommandId("STOP-SB-1:a1:stop_sandbox:4"),
      1,
      {
        kind: "needs_you_error",
        reason: "503 sandbox API down",
      }
    ).record;
    expect(stopFail.state.kind).toBe("stuck");
    const resumeStopOnly = receiveTicketEvent(
      stopFail,
      { kind: "assigned", comment: "Retry stop" },
      asDeliveryId("ss-1")
    );
    expect(
      resumeStopOnly.emittedCommands.some((c) => c.kind === "stop_sandbox")
    ).toBe(true);
    expect(
      resumeStopOnly.emittedCommands.some((c) => c.kind === "open_pr")
    ).toBe(false);

    // Fail BOTH open_pr and stop_sandbox while no slot held after open_pr failed.
    const bothPending: TicketRecord = {
      ...base,
      state: {
        ...base.state,
        kind: "pr_open",
        attempt: 1,
        hasOpenPr: false,
        hasSlot: true,
        slotGrantId: asCapacityRequestId("SLOT-BOTH"),
      },
      pendingCommands: [
        {
          command: {
            kind: "open_pr",
            commandId: asCommandId("STOP-SB-1:a1:open_pr:5"),
            ticketKey: asTicketKey("STOP-SB-1"),
            prTitle: "Fix",
            prSummary: "Summary",
          },
          attempt: 1,
          dispatched: true,
          everDispatched: true,
          retries: 0,
        },
        {
          command: {
            kind: "stop_sandbox",
            commandId: asCommandId("STOP-SB-1:a1:stop_sandbox:6"),
            ticketKey: asTicketKey("STOP-SB-1"),
          },
          attempt: 1,
          dispatched: true,
          everDispatched: true,
          retries: 0,
        },
      ],
    };
    const openFail = applyCommandResult(
      bothPending,
      asCommandId("STOP-SB-1:a1:open_pr:5"),
      1,
      {
        kind: "needs_you_error",
        reason: "GitHub 500",
      }
    ).record;
    const stopAlsoFail = applyCommandResult(
      openFail,
      asCommandId("STOP-SB-1:a1:stop_sandbox:6"),
      1,
      {
        kind: "needs_you_error",
        reason: "Sandbox 500",
      }
    ).record;

    const waitingSlot = receiveTicketEvent(
      stopAlsoFail,
      { kind: "assigned", comment: "Retry both" },
      asDeliveryId("ss-2")
    );
    expect(waitingSlot.record.state.kind).toBe("waiting");
    const slotReq = required(
      waitingSlot.emittedCommands.find((c) => c.kind === "request_capacity")
    );
    if (slotReq.kind !== "request_capacity") {
      throw new Error("Expected slot request");
    }
    const granted = required(
      capacityMachine.transition(
        createCapacityState(
          { reviewSlots: 2, dailySpendMicros: asUsdMicros(5_000_000) },
          "2026-12-06"
        ),
        toCapacityRequestEvent(slotReq)
      ).commands[0]
    );
    const replayedBoth = applyCommandResult(
      markCommandsDispatched(waitingSlot.record, [slotReq.commandId]),
      slotReq.commandId,
      1,
      { kind: "event", event: capacityGrantToTicketEvent(granted) }
    );
    expect(replayedBoth.emittedCommands).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "open_pr",
          commandId: "STOP-SB-1:a1:open_pr:5",
        }),
        expect.objectContaining({
          kind: "stop_sandbox",
          commandId: "STOP-SB-1:a1:stop_sandbox:6",
        }),
      ])
    );
  });

  it("cleans up remote branch/PR when ignoring after dispatched save-push resume or close_pr failure, and preserves stop_agent across attempts", () => {
    // 1. Dispatched push_branch(save_stuck) -> immediate resume -> ignore before slot grant emits delete_branch.
    const setup = driveToFixingWithStartSandbox({
      ticketKey: "ABN-RES-1",
      budgetLimitMicros: asUsdMicros(500_000),
    });
    let rec = setup.record;
    const sb = required(
      rec.pendingCommands.find((c) => c.command.kind === "start_sandbox")
    );
    rec = applyCommandResult(
      markCommandsDispatched(rec, [sb.command.commandId]),
      sb.command.commandId,
      sb.attempt,
      {
        kind: "event",
        event: { kind: "sandbox_ready" },
        costMicros: asUsdMicros(40_000),
      }
    ).record;
    const fixer = required(
      rec.pendingCommands.find((c) => c.command.kind === "run_fixer")
    );
    rec = applyCommandResult(
      markCommandsDispatched(rec, [fixer.command.commandId]),
      fixer.command.commandId,
      fixer.attempt,
      {
        kind: "event",
        event: { kind: "change_submitted", commitSha: "sha-dispatched" },
        costMicros: asUsdMicros(500_000),
      }
    ).record;
    const savePush = required(
      rec.pendingCommands.find((c) => c.command.kind === "push_branch")
    );
    rec = markCommandsDispatched(rec, [savePush.command.commandId]);
    rec = receiveTicketEvent(
      rec,
      { kind: "issue_commented", comment: "Keep going" },
      asDeliveryId("ar-1")
    ).record;
    const ignAfterResume = receiveTicketEvent(
      rec,
      { kind: "issue_ignored" },
      asDeliveryId("ar-ign")
    );
    expect(
      ignAfterResume.emittedCommands.some((c) => c.kind === "delete_branch")
    ).toBe(true);

    // 2. Ignore a stuck ticket whose close_pr failed with deferred delete_branch re-emits BOTH.
    let rec2 = createTicketRecord(asTicketKey("ABN-STUCK-2"));
    rec2 = {
      ...rec2,
      state: {
        ...rec2.state,
        kind: "stuck",
        attempt: 1,
        resumeState: "abandoned",
        stoppedAt: {
          kind: "close_pr",
          commandId: asCommandId("ABN-STUCK-2:a1:close_pr:3"),
        },
        deferredResumeCommands: [
          {
            kind: "delete_branch",
            commandId: asCommandId("ABN-STUCK-2:a1:delete_branch:4"),
          },
        ],
      },
    };
    const ignStuck = receiveTicketEvent(
      rec2,
      { kind: "issue_ignored" },
      asDeliveryId("as-2")
    );
    expect(ignStuck.emittedCommands).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "close_pr",
          commandId: "ABN-STUCK-2:a1:close_pr:3",
        }),
        expect.objectContaining({
          kind: "delete_branch",
          commandId: "ABN-STUCK-2:a1:delete_branch:4",
        }),
      ])
    );

    // 3. Reassignment keeps stop_agent alive across attempt 2 until acknowledged.
    let rec3 = createTicketRecord(asTicketKey("STOP-AGT-1"));
    rec3 = receiveTicketEvent(
      rec3,
      { kind: "assigned" },
      asDeliveryId("sa-1")
    ).record;
    const req3 = required(
      rec3.pendingCommands.find((c) => c.command.kind === "request_capacity")
    );
    if (req3.command.kind !== "request_capacity") {
      throw new Error("Expected request_capacity");
    }
    const grant3 = required(
      capacityMachine.transition(
        createCapacityState(
          { reviewSlots: 1, dailySpendMicros: asUsdMicros(5_000_000) },
          "2026-12-06"
        ),
        toCapacityRequestEvent(req3.command)
      ).commands[0]
    );
    rec3 = applyCommandResult(
      markCommandsDispatched(rec3, [req3.command.commandId]),
      req3.command.commandId,
      req3.attempt,
      { kind: "event", event: capacityGrantToTicketEvent(grant3) }
    ).record;
    const g3 = required(
      rec3.pendingCommands.find((c) => c.command.kind === "gather_evidence")
    );
    rec3 = applyCommandResult(
      markCommandsDispatched(rec3, [g3.command.commandId]),
      g3.command.commandId,
      g3.attempt,
      { kind: "ack" }
    ).record;
    const tri3 = required(
      rec3.pendingCommands.find((c) => c.command.kind === "run_triager")
    );
    rec3 = markCommandsDispatched(rec3, [tri3.command.commandId]);
    rec3 = applyCommandResult(rec3, tri3.command.commandId, tri3.attempt, {
      kind: "retryable_error",
      reason: "504",
    }).record;
    const ign3 = receiveTicketEvent(
      rec3,
      { kind: "issue_ignored" },
      asDeliveryId("sa-ign")
    );
    const stopAgentCmd = required(
      ign3.emittedCommands.find((c) => c.kind === "stop_agent")
    );
    expect(stopAgentCmd).toBeDefined();

    const reassigned = receiveTicketEvent(
      ign3.record,
      { kind: "assigned" },
      asDeliveryId("sa-reassign")
    );
    expect(reassigned.record.state.attempt).toBe(2);
    expect(
      reassigned.record.pendingCommands.some(
        (c) => c.command.commandId === stopAgentCmd.commandId
      )
    ).toBe(true);
    const ackedStopAgent = applyCommandResult(
      markCommandsDispatched(reassigned.record, [stopAgentCmd.commandId]),
      stopAgentCmd.commandId,
      1,
      { kind: "ack" }
    );
    expect(ackedStopAgent.applied).toBe(true);
    expect(
      ackedStopAgent.record.pendingCommands.some(
        (c) => c.command.commandId === stopAgentCmd.commandId
      )
    ).toBe(false);
  });

  it("preserves targetRepo and resume hint when budget-limited triage resumes into fixing", () => {
    let rec = createTicketRecord(asTicketKey("HINT-REPO-1"), {
      budgetLimitMicros: asUsdMicros(80_000),
    });
    let cap = createCapacityState(
      { reviewSlots: 1, dailySpendMicros: asUsdMicros(10_000_000) },
      "2026-12-06"
    );
    const grantReq = (r: TicketRecord) => {
      const req = required(
        r.pendingCommands.find((c) => c.command.kind === "request_capacity")
      );
      if (req.command.kind !== "request_capacity") {
        throw new Error("Expected request_capacity");
      }
      const step = capacityMachine.transition(
        cap,
        toCapacityRequestEvent(req.command)
      );
      cap = step.next;
      return applyCommandResult(
        markCommandsDispatched(r, [req.command.commandId]),
        req.command.commandId,
        req.attempt,
        {
          kind: "event",
          event: capacityGrantToTicketEvent(required(step.commands[0])),
        }
      ).record;
    };

    rec = grantReq(
      receiveTicketEvent(rec, { kind: "assigned" }, asDeliveryId("hr-1")).record
    );
    const g = required(
      rec.pendingCommands.find((c) => c.command.kind === "gather_evidence")
    );
    rec = applyCommandResult(
      markCommandsDispatched(rec, [g.command.commandId]),
      g.command.commandId,
      g.attempt,
      { kind: "ack" }
    ).record;
    const t = required(
      rec.pendingCommands.find((c) => c.command.kind === "run_triager")
    );
    rec = applyCommandResult(
      markCommandsDispatched(rec, [t.command.commandId]),
      t.command.commandId,
      t.attempt,
      {
        kind: "event",
        event: {
          kind: "triaged",
          verdict: "fix",
          summary: "Fix null pointer",
          targetRepo: "acme/service",
        },
        costMicros: asUsdMicros(80_000),
      }
    ).record;
    for (const s of rec.pendingCommands) {
      if (s.command.kind === "settle_capacity") {
        cap = capacityMachine.transition(cap, {
          kind: "settle",
          requestId: s.command.reservationId,
          actualMicros: s.command.actualMicros,
        }).next;
        rec = applyCommandResult(
          markCommandsDispatched(rec, [s.command.commandId]),
          s.command.commandId,
          s.attempt,
          { kind: "ack" }
        ).record;
      }
    }
    expect(rec.state.kind).toBe("stuck");
    expect(rec.state.targetRepo).toBe("acme/service");

    rec = grantReq(
      receiveTicketEvent(
        rec,
        { kind: "issue_commented", comment: "Restrict fix to cursor guard" },
        asDeliveryId("hr-2")
      ).record
    );
    const sb = required(
      rec.pendingCommands.find((c) => c.command.kind === "start_sandbox")
    );
    const ready = applyCommandResult(
      markCommandsDispatched(rec, [sb.command.commandId]),
      sb.command.commandId,
      sb.attempt,
      {
        kind: "event",
        event: { kind: "sandbox_ready" },
        costMicros: asUsdMicros(40_000),
      }
    );
    const fixer = ready.emittedCommands.find((c) => c.kind === "run_fixer");
    expect(ready.record.state.targetRepo).toBe("acme/service");
    expect(fixer?.kind === "run_fixer" ? fixer.hint : undefined).toBe(
      "Restrict fix to cursor guard"
    );
  });

  it("enforces repo on branch-only intake, isolates retired PR keys per repo, and ignores delayed ci_failed for older SHAs", () => {
    const branchMissingRepoDrop = intakeWebhook({
      setupState: { kind: "ready" },
      stage: "prod",
      configuredProjects: ["skill-studio-api"],
      knownTickets: {
        "REPO-1": { kind: "pr_open" },
      },
      ticketKeyByBranch: {
        "factory/REPO-1": asTicketKey("REPO-1"),
      },
      webhook: {
        from: "forge",
        payload: {
          kind: "pr_merged",
          deliveryId: asDeliveryId("repo-drop-1"),
          branch: "factory/REPO-1",
          prNumber: 7,
          repo: "evil/fork",
        },
      },
    });
    expect(branchMissingRepoDrop).toEqual({
      kind: "drop",
      deliveryId: asDeliveryId("repo-drop-1"),
      reason: "wrong_repo",
    });

    const prReuseOtherRepo: TicketRecord = {
      ...createTicketRecord(asTicketKey("REPO-2")),
      state: {
        ...createInitialTicketState(asTicketKey("REPO-2")),
        kind: "pr_open",
        attempt: 2,
        hasOpenPr: true,
        prNumber: 7,
        targetRepo: "org/repo-b",
        retiredPrKeys: ["org/repo-a:7"],
        lastCommitSha: "sha-latest",
      },
    };
    const mergedSecondRepo = receiveTicketEvent(
      prReuseOtherRepo,
      { kind: "pr_merged", prNumber: 7, repo: "org/repo-b" },
      asDeliveryId("repo-b-merge")
    );
    expect(mergedSecondRepo.record.state.kind).toBe("merged");

    const staleCi = receiveTicketEvent(
      prReuseOtherRepo,
      {
        kind: "ci_failed",
        logExcerpt: "old failure",
        checkSuiteId: 88,
        repo: "org/repo-b",
        headSha: "sha-older",
      },
      asDeliveryId("stale-ci")
    );
    expect(staleCi.record.state.kind).toBe("pr_open");
    expect(staleCi.emittedCommands).toHaveLength(0);
  });

  it("keeps first-round sandbox restarts cloning from default until branch_pushed and gates run_triager on gather_evidence", () => {
    let sb = sandboxMachine.transition(INITIAL_SANDBOX_STATE, {
      kind: "ticket_entered_fixing",
      ticketKey: asTicketKey("SB-CLONE-1"),
      branch: "factory/SB-CLONE-1",
      hasExistingBranch: false,
    }).next;
    sb = sandboxMachine.transition(sb, { kind: "clone_done" }).next;
    const restartBeforePush = sandboxMachine.transition(sb, {
      kind: "container_restarted",
    });
    expect(restartBeforePush.commands).toEqual([
      {
        kind: "ensure_sandbox_and_clone",
        ticketKey: asTicketKey("SB-CLONE-1"),
        branch: "factory/SB-CLONE-1",
        cloneFrom: "default",
      },
    ]);
    sb = sandboxMachine.transition(restartBeforePush.next, {
      kind: "clone_done",
    }).next;
    sb = sandboxMachine.transition(sb, { kind: "branch_pushed" }).next;
    const restartAfterPush = sandboxMachine.transition(sb, {
      kind: "container_restarted",
    });
    expect(restartAfterPush.commands).toEqual([
      {
        kind: "ensure_sandbox_and_clone",
        ticketKey: asTicketKey("SB-CLONE-1"),
        branch: "factory/SB-CLONE-1",
        cloneFrom: "ticket_branch",
      },
    ]);

    let triRec = createTicketRecord(asTicketKey("GATHER-GATE-1"));
    triRec = receiveTicketEvent(
      triRec,
      { kind: "assigned" },
      asDeliveryId("gg-1")
    ).record;
    const triReq = required(
      triRec.pendingCommands.find((c) => c.command.kind === "request_capacity")
    );
    if (triReq.command.kind !== "request_capacity") {
      throw new Error("Expected triage request");
    }
    const cap = required(
      capacityMachine.transition(
        createCapacityState(
          { reviewSlots: 1, dailySpendMicros: asUsdMicros(5_000_000) },
          "2026-12-06"
        ),
        toCapacityRequestEvent(triReq.command)
      ).commands[0]
    );
    const afterGrant = applyCommandResult(
      markCommandsDispatched(triRec, [triReq.command.commandId]),
      triReq.command.commandId,
      1,
      { kind: "event", event: capacityGrantToTicketEvent(cap) }
    );
    expect(afterGrant.emittedCommands.map((c) => c.kind)).toEqual([
      "gather_evidence",
    ]);
    const prematureTriaged = receiveTicketEvent(
      afterGrant.record,
      { kind: "triaged", verdict: "decline", summary: "Skip" },
      asDeliveryId("gg-pre")
    );
    expect(prematureTriaged.record.state.kind).toBe("triaging");
    expect(prematureTriaged.emittedCommands).toHaveLength(0);

    const gatherCmd = required(
      afterGrant.record.pendingCommands.find(
        (c) => c.command.kind === "gather_evidence"
      )
    );
    const failedGather = applyCommandResult(
      markCommandsDispatched(afterGrant.record, [gatherCmd.command.commandId]),
      gatherCmd.command.commandId,
      1,
      { kind: "needs_you_error", reason: "Sentry 401" }
    );
    expect(failedGather.record.state.kind).toBe("stuck");
    expect(
      failedGather.emittedCommands.some((c) => c.kind === "release_capacity")
    ).toBe(true);
  });

  it("ignores stale delayed triage grant while holding a fixer grant behind pending stop_sandbox", () => {
    const start = driveToFixingWithStartSandbox({ ticketKey: "HOLD-GRANT-1" });
    const sandboxCmd = required(
      start.record.pendingCommands.find(
        (c) => c.command.kind === "start_sandbox"
      )
    ).command;
    let rec = applyCommandResult(
      markCommandsDispatched(start.record, [sandboxCmd.commandId]),
      sandboxCmd.commandId,
      1,
      { kind: "event", event: { kind: "sandbox_ready" } }
    ).record;
    const fixerCmd = required(
      rec.pendingCommands.find((c) => c.command.kind === "run_fixer")
    ).command;
    rec = applyCommandResult(
      markCommandsDispatched(rec, [fixerCmd.commandId]),
      fixerCmd.commandId,
      1,
      {
        kind: "event",
        event: { kind: "change_submitted", commitSha: "sha-hold-1" },
      }
    ).record;
    const pushCmd = required(
      rec.pendingCommands.find((c) => c.command.kind === "push_branch")
    ).command;
    rec = applyCommandResult(
      markCommandsDispatched(rec, [pushCmd.commandId]),
      pushCmd.commandId,
      1,
      {
        kind: "event",
        event: { kind: "pushed" },
      }
    ).record;
    const revReq = required(
      rec.pendingCommands.find((c) => c.command.kind === "request_capacity")
    ).command;
    if (revReq.kind !== "request_capacity") {
      throw new Error("Expected reviewer capacity request");
    }
    const cap0 = createCapacityState(
      { reviewSlots: 2, dailySpendMicros: asUsdMicros(10_000_000) },
      "2026-12-06"
    );
    const revCap = capacityMachine.transition(
      cap0,
      toCapacityRequestEvent(revReq)
    );
    rec = applyCommandResult(
      markCommandsDispatched(rec, [revReq.commandId]),
      revReq.commandId,
      1,
      {
        kind: "event",
        event: capacityGrantToTicketEvent(required(revCap.commands[0])),
      }
    ).record;
    const revCmd = required(
      rec.pendingCommands.find((c) => c.command.kind === "run_reviewer")
    ).command;
    rec = applyCommandResult(
      markCommandsDispatched(rec, [revCmd.commandId]),
      revCmd.commandId,
      1,
      {
        kind: "event",
        event: { kind: "reviewer_passed", prTitle: "Fix", prSummary: "Ready" },
      }
    ).record;
    const openCmd = required(
      rec.pendingCommands.find((c) => c.command.kind === "open_pr")
    ).command;
    rec = applyCommandResult(
      markCommandsDispatched(rec, [openCmd.commandId]),
      openCmd.commandId,
      1,
      {
        kind: "ack",
        prOpened: true,
        prNumber: 42,
        repo: "sergical/skill-studio",
      }
    ).record;
    // stop_sandbox remains pending while early ci_failed moves to waiting(mid_step).
    rec = receiveTicketEvent(
      rec,
      {
        kind: "ci_failed",
        logExcerpt: "test fail",
        checkSuiteId: 11,
        repo: "sergical/skill-studio",
        headSha: "sha-hold-1",
      },
      asDeliveryId("hg-ci")
    ).record;
    const fixReq = required(
      rec.pendingCommands.find((c) => c.command.kind === "request_capacity")
    ).command;
    if (fixReq.kind !== "request_capacity") {
      throw new Error("Expected fixer capacity request");
    }
    const fixGrant = required(
      capacityMachine.transition(revCap.next, toCapacityRequestEvent(fixReq))
        .commands[0]
    );
    const heldStep = receiveTicketEvent(
      markCommandsDispatched(rec, [fixReq.commandId]),
      capacityGrantToTicketEvent(fixGrant),
      asDeliveryId("hg-fix-grant")
    );
    expect(heldStep.record.state.kind).toBe("waiting");
    expect(heldStep.record.state.queuedAfterCleanup?.event.kind).toBe(
      "capacity_granted"
    );

    // Stale triage grant arriving while stop_sandbox is still pending must be ignored.
    const staleTriageGrant = receiveTicketEvent(
      heldStep.record,
      {
        kind: "capacity_granted",
        requestId: asCapacityRequestId("HOLD-GRANT-1:a1:triage:1"),
        reservationId: asCapacityRequestId("HOLD-GRANT-1:a1:triage:1"),
      },
      asDeliveryId("hg-stale-triage")
    );
    expect(staleTriageGrant.emittedCommands).toHaveLength(0);
    expect(staleTriageGrant.record.state.queuedAfterCleanup?.event).toEqual(
      heldStep.record.state.queuedAfterCleanup?.event
    );

    // Branch A: acking stop_sandbox drains the held fixer grant (not stale triage).
    const stopCmd = required(
      staleTriageGrant.record.pendingCommands.find(
        (c) => c.command.kind === "stop_sandbox"
      )
    ).command;
    const drained = applyCommandResult(
      markCommandsDispatched(staleTriageGrant.record, [stopCmd.commandId]),
      stopCmd.commandId,
      1,
      { kind: "ack" }
    );
    const startedSandbox = drained.emittedCommands.find(
      (c) => c.kind === "start_sandbox"
    );
    expect(startedSandbox).toMatchObject({
      kind: "start_sandbox",
      reservationId: fixGrant.grant.reservationId,
    });

    // Branch B: ignoring while held grant waits on stop_sandbox releases capacity without false cancel.
    const abandoned = receiveTicketEvent(
      staleTriageGrant.record,
      { kind: "issue_ignored" },
      asDeliveryId("hg-ignore")
    );
    expect(abandoned.emittedCommands).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "release_capacity",
          reservationId: fixGrant.grant.reservationId,
        }),
      ])
    );
    expect(
      abandoned.emittedCommands.some(
        (c) => c.kind === "cancel_capacity_request"
      )
    ).toBe(false);
  });

  it("preserves pending open_pr across stop_sandbox failure in pr_open and replays both with original commandIds on resume", () => {
    const base = createTicketRecord(asTicketKey("KEEP-OPEN-1"));
    const bothPending: TicketRecord = {
      ...base,
      state: {
        ...base.state,
        kind: "pr_open",
        attempt: 1,
        hasOpenPr: false,
        prOpenPending: true,
        hasSlot: true,
        slotGrantId: asCapacityRequestId("SLOT-KEEP"),
      },
      pendingCommands: [
        {
          command: {
            kind: "open_pr",
            commandId: asCommandId("KEEP-OPEN-1:a1:open_pr:5"),
            ticketKey: asTicketKey("KEEP-OPEN-1"),
            prTitle: "Keep open_pr title",
            prSummary: "Keep open_pr summary",
          },
          attempt: 1,
          dispatched: true,
          everDispatched: true,
          retries: 0,
        },
        {
          command: {
            kind: "stop_sandbox",
            commandId: asCommandId("KEEP-OPEN-1:a1:stop_sandbox:6"),
            ticketKey: asTicketKey("KEEP-OPEN-1"),
          },
          attempt: 1,
          dispatched: true,
          everDispatched: true,
          retries: 0,
        },
      ],
    };

    const stopFail = applyCommandResult(
      bothPending,
      asCommandId("KEEP-OPEN-1:a1:stop_sandbox:6"),
      1,
      {
        kind: "needs_you_error",
        reason: "Sandbox stop timeout",
      }
    ).record;
    expect(stopFail.state.kind).toBe("stuck");
    expect(stopFail.state.deferredResumeCommands).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "open_pr",
          commandId: "KEEP-OPEN-1:a1:open_pr:5",
        }),
      ])
    );

    const waitingSlot = receiveTicketEvent(
      stopFail,
      { kind: "assigned", comment: "Retry sandbox stop and PR" },
      asDeliveryId("ko-resume")
    );
    expect(waitingSlot.record.state.kind).toBe("waiting");
    const slotReq = required(
      waitingSlot.emittedCommands.find((c) => c.kind === "request_capacity")
    );
    if (slotReq.kind !== "request_capacity") {
      throw new Error("Expected slot request");
    }
    const granted = required(
      capacityMachine.transition(
        createCapacityState(
          { reviewSlots: 2, dailySpendMicros: asUsdMicros(5_000_000) },
          "2026-12-06"
        ),
        toCapacityRequestEvent(slotReq)
      ).commands[0]
    );
    const resumed = applyCommandResult(
      markCommandsDispatched(waitingSlot.record, [slotReq.commandId]),
      slotReq.commandId,
      1,
      { kind: "event", event: capacityGrantToTicketEvent(granted) }
    );
    expect(resumed.record.state.kind).toBe("pr_open");
    expect(resumed.emittedCommands).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "stop_sandbox",
          commandId: "KEEP-OPEN-1:a1:stop_sandbox:6",
        }),
        expect.objectContaining({
          kind: "open_pr",
          commandId: "KEEP-OPEN-1:a1:open_pr:5",
          prTitle: "Keep open_pr title",
          prSummary: "Keep open_pr summary",
        }),
      ])
    );
  });

  it("keeps open_pr pending across early ci_failed and accepts pr_merged while waiting", () => {
    const start = driveToFixingWithStartSandbox({ ticketKey: "EARLY-CI-PR-1" });
    const sandboxCmd = required(
      start.record.pendingCommands.find(
        (c) => c.command.kind === "start_sandbox"
      )
    ).command;
    let rec = applyCommandResult(
      markCommandsDispatched(start.record, [sandboxCmd.commandId]),
      sandboxCmd.commandId,
      1,
      { kind: "event", event: { kind: "sandbox_ready" } }
    ).record;
    const fixerCmd = required(
      rec.pendingCommands.find((c) => c.command.kind === "run_fixer")
    ).command;
    rec = applyCommandResult(
      markCommandsDispatched(rec, [fixerCmd.commandId]),
      fixerCmd.commandId,
      1,
      {
        kind: "event",
        event: { kind: "change_submitted", commitSha: "sha-early-ci" },
      }
    ).record;
    const pushCmd = required(
      rec.pendingCommands.find((c) => c.command.kind === "push_branch")
    ).command;
    rec = applyCommandResult(
      markCommandsDispatched(rec, [pushCmd.commandId]),
      pushCmd.commandId,
      1,
      {
        kind: "event",
        event: { kind: "pushed" },
      }
    ).record;
    const revReq = required(
      rec.pendingCommands.find((c) => c.command.kind === "request_capacity")
    ).command;
    if (revReq.kind !== "request_capacity") {
      throw new Error("Expected reviewer capacity request");
    }
    const cap = required(
      capacityMachine.transition(
        createCapacityState(
          { reviewSlots: 2, dailySpendMicros: asUsdMicros(10_000_000) },
          "2026-12-06"
        ),
        toCapacityRequestEvent(revReq)
      ).commands[0]
    );
    rec = applyCommandResult(
      markCommandsDispatched(rec, [revReq.commandId]),
      revReq.commandId,
      1,
      {
        kind: "event",
        event: capacityGrantToTicketEvent(cap),
      }
    ).record;
    const revCmd = required(
      rec.pendingCommands.find((c) => c.command.kind === "run_reviewer")
    ).command;
    rec = applyCommandResult(
      markCommandsDispatched(rec, [revCmd.commandId]),
      revCmd.commandId,
      1,
      {
        kind: "event",
        event: { kind: "reviewer_passed", prTitle: "Fix", prSummary: "Done" },
      }
    ).record;
    const openCmd = required(
      rec.pendingCommands.find((c) => c.command.kind === "open_pr")
    ).command;
    rec = markCommandsDispatched(rec, [openCmd.commandId]);

    // Early ci_failed arrives before open_pr returns ack -> open_pr stays pending in waiting.
    const earlyCi = receiveTicketEvent(
      rec,
      {
        kind: "ci_failed",
        logExcerpt: "lint failed",
        checkSuiteId: 77,
        repo: "sergical/skill-studio",
        headSha: "sha-early-ci",
      },
      asDeliveryId("ecp-ci")
    );
    expect(earlyCi.record.state.kind).toBe("waiting");
    expect(
      earlyCi.record.pendingCommands.some(
        (c) => c.command.commandId === openCmd.commandId
      )
    ).toBe(true);

    // Branch A: pr_merged in waiting succeeds immediately without prior unconfirmed PR ambiguity.
    const mergedEarly = receiveTicketEvent(
      earlyCi.record,
      { kind: "pr_merged", prNumber: 9, repo: "sergical/skill-studio" },
      asDeliveryId("ecp-merge")
    );
    expect(mergedEarly.record.state.kind).toBe("merged");

    // Branch B: open_pr ack arriving while in waiting populates hasOpenPr and prNumber.
    const ackedInWaiting = applyCommandResult(
      earlyCi.record,
      openCmd.commandId,
      1,
      {
        kind: "ack",
        prOpened: true,
        prNumber: 9,
        repo: "sergical/skill-studio",
      }
    );
    expect(ackedInWaiting.record.state.hasOpenPr).toBe(true);
    expect(ackedInWaiting.record.state.prNumber).toBe(9);
  });

  it("blocks delayed pr_closed from an abandoned unconfirmed attempt until the new attempt open_pr acknowledges its PR number", () => {
    // Attempt 1 dispatches open_pr and gets abandoned before ack -> unconfirmedPriorPr = true.
    let rec = createTicketRecord(asTicketKey("UNCONF-PR-1"));
    rec = receiveTicketEvent(
      rec,
      { kind: "assigned" },
      asDeliveryId("up-a1")
    ).record;
    const a1Open = driveToDispatchedOpenPr(rec, "a1");
    rec = receiveTicketEvent(
      a1Open.record,
      { kind: "issue_ignored" },
      asDeliveryId("up-ign")
    ).record;
    expect(rec.state.kind).toBe("abandoned");
    expect(rec.state.unconfirmedPriorPr).toBe(true);

    for (const cleanup of rec.pendingCommands) {
      rec = applyCommandResult(
        markCommandsDispatched(rec, [cleanup.command.commandId]),
        cleanup.command.commandId,
        cleanup.attempt,
        { kind: "ack" }
      ).record;
    }

    // Attempt 2 reaches pr_open with open_pr pending.
    rec = receiveTicketEvent(
      rec,
      { kind: "assigned" },
      asDeliveryId("up-a2")
    ).record;
    const a2Open = driveToDispatchedOpenPr(rec, "a2");
    expect(a2Open.record.state.attempt).toBe(2);
    expect(a2Open.record.state.kind).toBe("pr_open");

    // Delayed pr_closed(7) from Attempt 1 must emit reconcile rather than abandoning Attempt 2.
    const delayedClose = receiveTicketEvent(
      a2Open.record,
      { kind: "pr_closed", prNumber: 7, repo: "sergical/skill-studio" },
      asDeliveryId("up-stale-close")
    );
    expect(delayedClose.record.state.kind).toBe("pr_open");
    expect(
      delayedClose.record.pendingCommands.some(
        (c) => c.command.commandId === a2Open.openCmd.commandId
      )
    ).toBe(true);
    expect(
      delayedClose.emittedCommands.some((c) => c.kind === "reconcile")
    ).toBe(true);

    // Once Attempt 2 open_pr acks with #8, stale pr_closed(7) is ignored and pr_merged(8) succeeds.
    const ackedA2 = applyCommandResult(
      delayedClose.record,
      a2Open.openCmd.commandId,
      2,
      {
        kind: "ack",
        prOpened: true,
        prNumber: 8,
        repo: "sergical/skill-studio",
      }
    ).record;
    const stillOpen = receiveTicketEvent(
      ackedA2,
      { kind: "pr_closed", prNumber: 7, repo: "sergical/skill-studio" },
      asDeliveryId("up-late-close-7")
    );
    expect(stillOpen.record.state.kind).toBe("pr_open");
    const mergedA2 = receiveTicketEvent(
      stillOpen.record,
      { kind: "pr_merged", prNumber: 8, repo: "sergical/skill-studio" },
      asDeliveryId("up-merge-8")
    );
    expect(mergedA2.record.state.kind).toBe("merged");
  });

  it("marks branchMayExist when dispatched round-1 push_branch exhausts retries and emits delete_branch on ignore", () => {
    const base = createTicketRecord(asTicketKey("EXH-PUSH-1"));
    const pushCmdId = asCommandId("EXH-PUSH-1:a1:push:1");
    const pushing: TicketRecord = {
      ...base,
      state: {
        ...base.state,
        kind: "fixing",
        attempt: 1,
        hasBranch: false,
        sandboxActive: true,
        fixLoop: {
          kind: "pushing",
          round: 1,
          goal: "fix",
          commitSha: "sha-exh-1",
        },
      },
      pendingCommands: [
        {
          command: {
            kind: "push_branch",
            commandId: pushCmdId,
            ticketKey: asTicketKey("EXH-PUSH-1"),
            commitSha: "sha-exh-1",
            round: 1,
            purpose: "round",
          },
          attempt: 1,
          dispatched: true,
          everDispatched: true,
          retries: MAX_COMMAND_RETRIES - 1,
        },
      ],
    };

    const exhausted = applyCommandResult(pushing, pushCmdId, 1, {
      kind: "retryable_error",
      reason: "502 Bad Gateway",
    });
    expect(exhausted.record.state.kind).toBe("stuck");
    expect(exhausted.record.state.branchMayExist).toBe(true);

    const ignored = receiveTicketEvent(
      exhausted.record,
      { kind: "issue_ignored" },
      asDeliveryId("ep-ign")
    );
    expect(
      ignored.emittedCommands.some((c) => c.kind === "delete_branch")
    ).toBe(true);
  });

  it("only matches retired PR numbers across repositories when neither the snapshot nor ticket specifies a repo", () => {
    const base = createInitialTicketState(asTicketKey("REPO-PR-1"));
    const inRepoB: TicketState = {
      ...base,
      kind: "pr_open",
      attempt: 2,
      hasOpenPr: true,
      prNumber: 7,
      targetRepo: "org/repo-b",
      retiredPrKeys: ["org/repo-a:7"],
    };

    const acceptRepoBOmit = planReconcileEvents(inRepoB, {
      issueStatus: "unresolved",
      prStatus: "merged",
      prNumber: 7,
    });
    expect(acceptRepoBOmit).toEqual([
      { kind: "pr_merged", prNumber: 7, repo: undefined },
    ]);

    const rejectRepoAOmit = planReconcileEvents(
      { ...inRepoB, targetRepo: "org/repo-a" },
      { issueStatus: "unresolved", prStatus: "merged", prNumber: 7 }
    );
    expect(rejectRepoAOmit).toEqual([]);

    const rejectUnknownRepoOmit = planReconcileEvents(
      { ...inRepoB, targetRepo: undefined },
      { issueStatus: "unresolved", prStatus: "merged", prNumber: 7 }
    );
    expect(rejectUnknownRepoOmit).toEqual([]);
  });

  it("preserves human resume hint through gather_evidence into run_triager after gather_evidence failure", () => {
    let rec = createTicketRecord(asTicketKey("GATHER-HINT-1"));
    rec = receiveTicketEvent(
      rec,
      { kind: "assigned" },
      asDeliveryId("gh-1")
    ).record;
    const req1 = required(
      rec.pendingCommands.find((c) => c.command.kind === "request_capacity")
    ).command;
    if (req1.kind !== "request_capacity") {
      throw new Error("Expected initial triage request");
    }
    const cap0 = createCapacityState(
      { reviewSlots: 2, dailySpendMicros: asUsdMicros(10_000_000) },
      "2026-12-06"
    );
    const grant1 = capacityMachine.transition(
      cap0,
      toCapacityRequestEvent(req1)
    );
    rec = applyCommandResult(
      markCommandsDispatched(rec, [req1.commandId]),
      req1.commandId,
      1,
      {
        kind: "event",
        event: capacityGrantToTicketEvent(required(grant1.commands[0])),
      }
    ).record;
    const gather1 = required(
      rec.pendingCommands.find((c) => c.command.kind === "gather_evidence")
    ).command;
    rec = applyCommandResult(
      markCommandsDispatched(rec, [gather1.commandId]),
      gather1.commandId,
      1,
      { kind: "needs_you_error", reason: "Sentry 502" }
    ).record;
    expect(rec.state.kind).toBe("stuck");

    const commented = receiveTicketEvent(
      rec,
      { kind: "issue_commented", comment: "Focus on auth middleware" },
      asDeliveryId("gh-comment")
    ).record;
    const req2 = required(
      commented.pendingCommands.find(
        (c) => c.command.kind === "request_capacity"
      )
    ).command;
    if (req2.kind !== "request_capacity") {
      throw new Error("Expected resume triage capacity request");
    }
    const grant2 = capacityMachine.transition(
      grant1.next,
      toCapacityRequestEvent(req2)
    );
    const afterResumeGrant = applyCommandResult(
      markCommandsDispatched(commented, [req2.commandId]),
      req2.commandId,
      1,
      {
        kind: "event",
        event: capacityGrantToTicketEvent(required(grant2.commands[0])),
      }
    ).record;
    const gather2 = required(
      afterResumeGrant.pendingCommands.find(
        (c) => c.command.kind === "gather_evidence"
      )
    ).command;
    const afterGatherAck = applyCommandResult(
      markCommandsDispatched(afterResumeGrant, [gather2.commandId]),
      gather2.commandId,
      1,
      { kind: "ack" }
    );
    expect(afterGatherAck.emittedCommands).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "run_triager",
          hint: "Focus on auth middleware",
        }),
      ])
    );
  });

  it("re-clones from ticket_branch when branch_pushed arrives during starting under both clone_done and restart orderings", () => {
    const start0 = sandboxMachine.transition(INITIAL_SANDBOX_STATE, {
      kind: "ticket_entered_fixing",
      ticketKey: asTicketKey("SB-START-PUSH"),
      branch: "factory/SB-START-PUSH",
      hasExistingBranch: false,
    }).next;
    expect(start0.kind).toBe("starting");

    const afterPush = sandboxMachine.transition(start0, {
      kind: "branch_pushed",
    });
    expect(afterPush.next).toMatchObject({
      kind: "starting",
      cloneFrom: "default",
      hasRemoteBranch: true,
    });
    expect(afterPush.commands).toHaveLength(0);

    // Ordering A: initial default clone finishes after branch_pushed -> must re-clone ticket_branch before ready.
    const recloneOnDone = sandboxMachine.transition(afterPush.next, {
      kind: "clone_done",
    });
    expect(recloneOnDone.next).toMatchObject({
      kind: "starting",
      cloneFrom: "ticket_branch",
      hasRemoteBranch: true,
    });
    expect(recloneOnDone.commands).toEqual([
      {
        kind: "ensure_sandbox_and_clone",
        ticketKey: asTicketKey("SB-START-PUSH"),
        branch: "factory/SB-START-PUSH",
        cloneFrom: "ticket_branch",
      },
    ]);
    const readyAfterReclone = sandboxMachine.transition(recloneOnDone.next, {
      kind: "clone_done",
    }).next;
    expect(readyAfterReclone).toMatchObject({
      kind: "ready",
      hasRemoteBranch: true,
    });
    expect(
      sandboxMachine.transition(readyAfterReclone, {
        kind: "container_restarted",
      }).commands
    ).toEqual([
      {
        kind: "ensure_sandbox_and_clone",
        ticketKey: asTicketKey("SB-START-PUSH"),
        branch: "factory/SB-START-PUSH",
        cloneFrom: "ticket_branch",
      },
    ]);

    // Ordering B: container_restarted arrives right after branch_pushed -> upgrades immediately to ticket_branch.
    const restartBeforeClone = sandboxMachine.transition(afterPush.next, {
      kind: "container_restarted",
    });
    expect(restartBeforeClone.next).toMatchObject({
      kind: "starting",
      cloneFrom: "ticket_branch",
      hasRemoteBranch: true,
    });
    expect(restartBeforeClone.commands).toEqual([
      {
        kind: "ensure_sandbox_and_clone",
        ticketKey: asTicketKey("SB-START-PUSH"),
        branch: "factory/SB-START-PUSH",
        cloneFrom: "ticket_branch",
      },
    ]);
    const readyAfterRestart = sandboxMachine.transition(
      restartBeforeClone.next,
      {
        kind: "clone_done",
      }
    ).next;
    expect(readyAfterRestart).toMatchObject({
      kind: "ready",
      hasRemoteBranch: true,
    });
  });

  it("preserves pending claim_issue across budget_spent stuck and replays its exact commandId on resume", () => {
    const start = driveToFixingWithStartSandbox({
      ticketKey: "CLAIM-STUCK-1",
      budgetLimitMicros: asUsdMicros(300_000),
    });
    const claimCmd = required(
      start.record.pendingCommands.find((c) => c.command.kind === "claim_issue")
    ).command;
    const sandboxCmd = required(
      start.record.pendingCommands.find(
        (c) => c.command.kind === "start_sandbox"
      )
    ).command;

    // Leave claim_issue un-acked while sandbox starts and run_fixer hits the attempt budget.
    const afterSandbox = applyCommandResult(
      markCommandsDispatched(start.record, [sandboxCmd.commandId]),
      sandboxCmd.commandId,
      1,
      {
        kind: "event",
        event: { kind: "sandbox_ready" },
        costMicros: asUsdMicros(50_000),
      }
    ).record;
    const fixerCmd = required(
      afterSandbox.pendingCommands.find((c) => c.command.kind === "run_fixer")
    ).command;
    const hitBudget = applyCommandResult(
      markCommandsDispatched(afterSandbox, [fixerCmd.commandId]),
      fixerCmd.commandId,
      1,
      {
        kind: "event",
        event: { kind: "change_submitted", commitSha: "sha-claim-1" },
        costMicros: asUsdMicros(250_000),
      }
    ).record;

    expect(hitBudget.state.kind).toBe("stuck");
    expect(hitBudget.state.deferredResumeCommands).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "claim_issue",
          commandId: claimCmd.commandId,
        }),
      ])
    );

    const resumed = receiveTicketEvent(
      hitBudget,
      { kind: "assigned", comment: "Continue fix" },
      asDeliveryId("cs-resume")
    );
    expect(resumed.emittedCommands).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "claim_issue",
          commandId: claimCmd.commandId,
        }),
      ])
    );
  });

  it("wakes every waiting ticket when Capacity frees slots, spend, or rolls over to a new day", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 6 }),
        fc.integer({ min: 1, max: 2 }),
        fc.integer({ min: 1_800_000, max: 3_500_000 }),
        (ticketCount, reviewSlots, dailySpendRaw) => {
          let capacity = createCapacityState(
            { reviewSlots, dailySpendMicros: asUsdMicros(dailySpendRaw) },
            "2026-12-06"
          );
          const records: TicketRecord[] = Array.from(
            { length: ticketCount },
            (_, i) => createTicketRecord(asTicketKey(`APP-${i + 1}`))
          );
          const everWaited = new Set<string>();
          const wokenFromWait = new Set<string>();

          const deliverGrantNotifications = (
            grants: typeof capacityMachine extends never
              ? never
              : ReturnType<typeof capacityMachine.transition>["commands"]
          ) => {
            for (const grantCmd of grants) {
              const targetIdx = records.findIndex(
                (r) => r.state.ticketKey === grantCmd.grant.ticketKey
              );
              if (targetIdx === -1) {
                continue;
              }
              const target = required(records[targetIdx]);
              if (target.state.kind === "waiting") {
                wokenFromWait.add(target.state.ticketKey);
              }
              const step = receiveTicketEvent(
                target,
                capacityGrantToTicketEvent(grantCmd)
              );
              records[targetIdx] = step.record;
            }
          };

          for (let i = 0; i < records.length; i += 1) {
            const step = receiveTicketEvent(
              required(records[i]),
              {
                kind: "alert_fired",
                issueUrl: `https://sentry.io/issues/${i + 1}`,
                title: `Bug ${i + 1}`,
              },
              asDeliveryId(`init-${i + 1}`)
            );
            records[i] = step.record;
            if (required(records[i]).state.kind === "waiting") {
              everWaited.add(required(records[i]).state.ticketKey);
            }
          }

          let dayNumber = 6;
          for (let round = 0; round < 400; round += 1) {
            let progressed = false;

            for (let i = 0; i < records.length; i += 1) {
              const current = required(records[i]);
              if (current.state.kind === "pr_open") {
                const merged = receiveTicketEvent(current, {
                  kind: "pr_merged",
                  prNumber: i + 1,
                });
                records[i] = merged.record;
                progressed = true;
                continue;
              }
              if (current.pendingCommands.length === 0) {
                continue;
              }

              const entry = required(current.pendingCommands[0]);
              const cmd = entry.command;
              records[i] = markCommandsDispatched(current, [cmd.commandId]);

              if (cmd.kind === "request_capacity") {
                const capStep = capacityMachine.transition(
                  capacity,
                  toCapacityRequestEvent(cmd)
                );
                capacity = capStep.next;
                if (capStep.commands.length > 0) {
                  deliverGrantNotifications(capStep.commands);
                  progressed = true;
                }
                continue;
              }

              if (cmd.kind === "settle_capacity") {
                const capStep = capacityMachine.transition(capacity, {
                  kind: "settle",
                  requestId: cmd.reservationId,
                  actualMicros: cmd.actualMicros,
                });
                capacity = capStep.next;
                records[i] = applyCommandResult(
                  required(records[i]),
                  cmd.commandId,
                  entry.attempt,
                  {
                    kind: "ack",
                  }
                ).record;
                deliverGrantNotifications(capStep.commands);
                progressed = true;
                continue;
              }

              if (cmd.kind === "release_slot") {
                const capStep = capacityMachine.transition(capacity, {
                  kind: "release_slot",
                  slotGrantId: cmd.slotGrantId,
                });
                capacity = capStep.next;
                records[i] = applyCommandResult(
                  required(records[i]),
                  cmd.commandId,
                  entry.attempt,
                  {
                    kind: "ack",
                  }
                ).record;
                deliverGrantNotifications(capStep.commands);
                progressed = true;
                continue;
              }

              const simulateCommand = (): CommandExecutionResult => {
                let execResult: CommandExecutionResult;
                if (cmd.kind === "run_triager") {
                  execResult = {
                    kind: "event",
                    event: {
                      kind: "triaged",
                      verdict: "fix",
                      summary: "Fix bug",
                    },
                    costMicros: asUsdMicros(100_000),
                  };
                } else if (cmd.kind === "start_sandbox") {
                  execResult = {
                    kind: "event",
                    event: { kind: "sandbox_ready" },
                    costMicros: asUsdMicros(50_000),
                  };
                } else if (cmd.kind === "run_fixer") {
                  execResult = {
                    kind: "event",
                    event: { kind: "change_submitted", commitSha: "abc123" },
                    costMicros: asUsdMicros(1_200_000),
                  };
                } else if (cmd.kind === "push_branch") {
                  execResult = { kind: "event", event: { kind: "pushed" } };
                } else if (cmd.kind === "run_reviewer") {
                  execResult = {
                    kind: "event",
                    event: {
                      kind: "reviewer_passed",
                      prTitle: "Fix",
                      prSummary: "Done",
                    },
                    costMicros: asUsdMicros(300_000),
                  };
                } else {
                  execResult = {
                    kind: "ack",
                    prOpened: cmd.kind === "open_pr",
                    prNumber: cmd.kind === "open_pr" ? i + 1 : undefined,
                    repo:
                      cmd.kind === "open_pr"
                        ? "sergical/skill-studio"
                        : undefined,
                  };
                }
                return execResult;
              };

              const execResult = simulateCommand();

              records[i] = applyCommandResult(
                required(records[i]),
                cmd.commandId,
                entry.attempt,
                execResult
              ).record;
              if (required(records[i]).state.kind === "waiting") {
                everWaited.add(required(records[i]).state.ticketKey);
              }
              progressed = true;
            }

            if (!progressed && capacity.waitingQueue.length > 0) {
              dayNumber += 1;
              const roll = capacityMachine.transition(capacity, {
                kind: "day_rollover",
                dayKey: `2026-12-${String(dayNumber).padStart(2, "0")}`,
              });
              capacity = roll.next;
              if (roll.commands.length > 0) {
                deliverGrantNotifications(roll.commands);
              }
            }

            if (
              records.every(
                (r) =>
                  r.state.kind === "merged" && r.pendingCommands.length === 0
              )
            ) {
              break;
            }
          }

          for (const key of everWaited) {
            expect(wokenFromWait.has(key)).toBe(true);
          }
          for (const rec of records) {
            expect(rec.state.kind).toBe("merged");
            expect(rec.pendingCommands).toHaveLength(0);
          }
          expect(Object.keys(capacity.activeSlots)).toHaveLength(0);
          expect(Object.keys(capacity.openReservations)).toHaveLength(0);
        }
      ),
      { numRuns: 200 }
    );
  });

  it("exercises every Ticket lifecycle state deterministically and checks random-walk invariants without statistical flakiness", () => {
    type WalkAction = "grant_pending_capacity" | TicketEvent;
    const allWalkEvents: readonly WalkAction[] = [
      "grant_pending_capacity",
      { kind: "alert_fired", issueUrl: "https://sentry.io/i/1", title: "Err" },
      { kind: "assigned" },
      { kind: "evidence_gathered" },
      { kind: "triaged", verdict: "fix", summary: "Fix" },
      { kind: "triaged", verdict: "instrument", summary: "Trace" },
      { kind: "triaged", verdict: "report", summary: "Report", findings: "f" },
      { kind: "triaged", verdict: "decline", summary: "Decline", reason: "r" },
      { kind: "sandbox_ready" },
      { kind: "change_submitted", commitSha: "deadbeef" },
      { kind: "pushed" },
      { kind: "reviewer_passed", prTitle: "Fix", prSummary: "Ok" },
      { kind: "reviewer_sent_back", review: "Fix nit" },
      {
        kind: "ci_failed",
        logExcerpt: "test failed",
        checkSuiteId: 1,
        headSha: "deadbeef",
      },
      { kind: "changes_requested", comment: "change", prNumber: 1 },
      { kind: "pr_merged", prNumber: 1 },
      { kind: "pr_closed", prNumber: 1 },
      { kind: "issue_resolved" },
      { kind: "issue_resolved_without_merged_pr" },
      { kind: "issue_regressed" },
      { kind: "issue_ignored" },
      { kind: "issue_commented", comment: "please resume" },
      { kind: "budget_spent", summary: "cap" },
      { kind: "command_needs_you", reason: "401" },
    ];

    const chooseStepAction = (
      state: TicketState,
      pickContextual: boolean,
      choiceIndex: number
    ): WalkAction => {
      if (!pickContextual) {
        return required(allWalkEvents[choiceIndex % allWalkEvents.length]);
      }
      const contextual: WalkAction[] = (() => {
        switch (state.kind) {
          case "none": {
            return [
              {
                kind: "alert_fired",
                issueUrl: "https://sentry.io/i/1",
                title: "Err",
              },
              { kind: "assigned" },
            ];
          }
          case "waiting": {
            return ["grant_pending_capacity", { kind: "issue_ignored" }];
          }
          case "triaging": {
            if (state.pendingTriager) {
              return [
                { kind: "evidence_gathered" },
                { kind: "budget_spent", summary: "cap" },
              ];
            }
            return [
              { kind: "triaged", verdict: "fix", summary: "Fix" },
              { kind: "triaged", verdict: "instrument", summary: "Trace" },
              {
                kind: "triaged",
                verdict: "report",
                summary: "Report",
                findings: "f",
              },
              {
                kind: "triaged",
                verdict: "decline",
                summary: "Decline",
                reason: "r",
              },
              { kind: "budget_spent", summary: "cap" },
            ];
          }
          case "fixing": {
            if (state.afterSandbox) {
              return [
                { kind: "sandbox_ready" },
                { kind: "command_needs_you", reason: "401" },
              ];
            }
            if (state.fixLoop?.kind === "pushing") {
              return [
                { kind: "pushed" },
                { kind: "budget_spent", summary: "cap" },
              ];
            }
            if (state.fixLoop?.kind === "reviewing") {
              return [
                { kind: "reviewer_passed", prTitle: "Fix", prSummary: "Ok" },
                { kind: "reviewer_sent_back", review: "Fix nit" },
              ];
            }
            return [
              { kind: "change_submitted", commitSha: "deadbeef" },
              { kind: "budget_spent", summary: "cap" },
            ];
          }
          case "pr_open": {
            return [
              { kind: "pr_merged", prNumber: state.prNumber ?? state.attempt },
              {
                kind: "ci_failed",
                logExcerpt: "test failed",
                checkSuiteId: 1,
                headSha: state.lastCommitSha,
              },
              { kind: "pr_closed", prNumber: state.prNumber ?? state.attempt },
            ];
          }
          case "reported":
          case "merged": {
            return [{ kind: "issue_resolved" }, { kind: "issue_regressed" }];
          }
          case "resolved":
          case "declined":
          case "abandoned":
          case "stuck": {
            return [
              { kind: "assigned" },
              { kind: "issue_commented", comment: "resume" },
            ];
          }
          default: {
            throw new Error("Unexpected ticket state");
          }
        }
      })();
      return required(contextual[choiceIndex % contextual.length]);
    };

    const canReachActiveWork = (start: TicketState): boolean => {
      let current = start;
      for (let steps = 0; steps < 8; steps += 1) {
        if (current.kind === "triaging" || current.kind === "fixing") {
          return true;
        }
        if (current.kind === "waiting") {
          if (!current.pendingCapacityRequestId) {
            return false;
          }
          current = grantStep(current);
          continue;
        }
        if (current.kind === "reported") {
          current = ticketMachine.transition(current, {
            kind: "issue_resolved",
          }).next;
          continue;
        }
        if (current.kind === "pr_open") {
          current = ticketMachine.transition(current, {
            kind: "ci_failed",
            logExcerpt: "retry",
            checkSuiteId: 2,
            headSha: current.lastCommitSha,
          }).next;
          continue;
        }
        if (current.kind === "merged") {
          current = ticketMachine.transition(current, {
            kind: "issue_regressed",
          }).next;
          continue;
        }
        current = ticketMachine.transition(current, { kind: "assigned" }).next;
      }
      return current.kind === "triaging" || current.kind === "fixing";
    };

    // Deterministic full lifecycle covering every state kind cleanly.
    const reached = new Set<string>();
    const recordState = (s: TicketState) => {
      reached.add(s.kind);
      return s;
    };
    let s = recordState(createInitialTicketState(asTicketKey("DET-1")));
    s = recordState(ticketMachine.transition(s, { kind: "assigned" }).next);
    s = recordState(grantStep(s));
    s = recordState(
      ticketMachine.transition(s, { kind: "evidence_gathered" }).next
    );
    s = recordState(
      ticketMachine.transition(s, {
        kind: "triaged",
        verdict: "fix",
        summary: "Fix",
      }).next
    );
    s = recordState(grantStep(s));
    s = recordState(
      ticketMachine.transition(s, { kind: "sandbox_ready" }).next
    );
    s = recordState(grantStep(s));
    s = recordState(
      ticketMachine.transition(s, {
        kind: "change_submitted",
        commitSha: "abc",
      }).next
    );
    s = recordState(ticketMachine.transition(s, { kind: "pushed" }).next);
    s = recordState(grantStep(s));
    const paused = ticketMachine.transition(s, {
      kind: "reviewer_sent_back",
      review: "Handle empty input",
      pause: true,
    }).next;
    expect(paused).toMatchObject({
      kind: "stuck",
      stoppedAt: { kind: "run_fixer", round: 2, review: "Handle empty input" },
    });
    expect(canReachActiveWork(paused)).toBe(true);
    s = recordState(
      ticketMachine.transition(s, {
        kind: "reviewer_passed",
        prTitle: "Fix",
        prSummary: "Done",
      }).next
    );
    s = recordState(
      ticketMachine.transition(s, { kind: "pr_merged", prNumber: 1 }).next
    );
    s = recordState(
      ticketMachine.transition(s, { kind: "issue_resolved" }).next
    );
    s = recordState(
      ticketMachine.transition(s, { kind: "command_needs_you", reason: "401" })
        .next
    );
    expect([...reached]).toEqual(
      expect.arrayContaining([
        "none",
        "waiting",
        "triaging",
        "fixing",
        "pr_open",
        "merged",
        "resolved",
        "stuck",
      ])
    );

    const triReport = ticketMachine.transition(
      grantStep(
        ticketMachine.transition(
          createInitialTicketState(asTicketKey("DET-2")),
          { kind: "assigned" }
        ).next
      ),
      { kind: "evidence_gathered" }
    ).next;
    expect(
      ticketMachine.transition(triReport, {
        kind: "triaged",
        verdict: "report",
        summary: "R",
        findings: "F",
      }).next.kind
    ).toBe("reported");
    expect(
      ticketMachine.transition(triReport, {
        kind: "triaged",
        verdict: "decline",
        summary: "D",
        reason: "Noise",
      }).next.kind
    ).toBe("declined");
    expect(
      ticketMachine.transition(triReport, { kind: "issue_ignored" }).next.kind
    ).toBe("abandoned");

    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            contextual: fc.boolean(),
            index: fc.integer({ min: 0, max: 100 }),
          }),
          { minLength: 20, maxLength: 60 }
        ),
        (steps) => {
          let ticket = createInitialTicketState(asTicketKey("APP-99"));

          for (const step of steps) {
            const action = chooseStepAction(
              ticket,
              step.contextual,
              step.index
            );
            ticket =
              action === "grant_pending_capacity"
                ? grantStep(ticket)
                : ticketMachine.transition(ticket, action).next;
            expect(canReachActiveWork(ticket)).toBe(true);
          }
        }
      ),
      { numRuns: 250 }
    );

    // Random walks over fixLoopMachine and sandboxMachine preserve totality and valid outcomes.
    fc.assert(
      fc.property(
        fc.array(
          fc.oneof(
            fc.constant({ kind: "change_submitted", commitSha: "c1" } as const),
            fc.constant({ kind: "pushed" } as const),
            fc.constant({ kind: "reviewer_sent_back", review: "r" } as const),
            fc.constant({ kind: "reviewer_passed" } as const),
            fc.constant({ kind: "budget_spent" } as const)
          ),
          { minLength: 1, maxLength: 15 }
        ),
        fc.array(
          fc.oneof(
            fc.constant({
              kind: "ticket_entered_fixing",
              ticketKey: asTicketKey("APP-99"),
              branch: "factory/APP-99",
              hasExistingBranch: false,
            } as const),
            fc.constant({ kind: "clone_done" } as const),
            fc.constant({ kind: "branch_pushed" } as const),
            fc.constant({ kind: "container_restarted" } as const),
            fc.constant({ kind: "ticket_left_fixing" } as const)
          ),
          { minLength: 1, maxLength: 15 }
        ),
        (flEvents, sbEvents) => {
          let fixLoop: FixLoopState = {
            kind: "writing",
            round: 1,
            goal: "fix",
          };
          for (const event of flEvents) {
            const prev = fixLoop;
            const res = fixLoopMachine.transition(fixLoop, event);
            if (prev.kind === "done") {
              expect(res.next).toEqual(prev);
              expect(res.commands).toHaveLength(0);
            }
            fixLoop = res.next;
          }

          let sandbox: SandboxState = INITIAL_SANDBOX_STATE;
          for (const event of sbEvents) {
            const res = sandboxMachine.transition(sandbox, event);
            if (res.next.kind === "ready") {
              expect(res.next.branch).toBe("factory/APP-99");
            }
            sandbox = res.next;
          }
        }
      ),
      { numRuns: 100 }
    );

    // Setup machine progresses monotonically to ready; reconcile on merged resolves when issue resolved.
    let setup: SetupState = INITIAL_SETUP_STATE;
    setup = setupMachine.transition(setup, { kind: "first_deploy" }).next;
    setup = setupMachine.transition(setup, { kind: "github_app_created" }).next;
    setup = setupMachine.transition(setup, {
      kind: "sentry_integration_configured",
    }).next;
    expect(setup.kind).toBe("ready");

    const mergedState: TicketState = {
      ...createInitialTicketState(asTicketKey("APP-99")),
      kind: "merged",
      attempt: 1,
    };
    expect(
      planReconcileEvents(mergedState, {
        issueStatus: "resolved",
        prStatus: "merged",
      })
    ).toEqual([{ kind: "issue_resolved" }]);

    // Intake routing gates: setup_not_ready, wrong_stage, unauthorized_commenter, self_comment.
    fc.assert(
      fc.property(
        fc.constantFrom(
          "new" as const,
          "needs_github_app" as const,
          "needs_sentry" as const,
          "ready" as const
        ),
        fc.constantFrom("prod" as const, "pr-12" as const),
        fc.boolean(),
        fc.boolean(),
        (setupKind, branchStage, authorHasWriteAccess, isBotAuthor) => {
          const ticketKey: TicketKey = asTicketKey("SKILL-STUDIO-API-2");
          const branch = ticketKeyToBranchName(branchStage, ticketKey);
          const input: IntakeInput = {
            setupState: { kind: setupKind },
            stage: "prod",
            configuredProjects: ["skill-studio-api"],
            knownTickets: {
              [ticketKey]: { kind: "pr_open", repo: "sergical/skill-studio" },
            },
            ticketKeyByBranch: { [branch]: ticketKey },
            webhook: {
              from: "forge",
              payload: {
                kind: "pr_feedback",
                deliveryId: asDeliveryId("gh-1"),
                branch,
                prNumber: 12,
                repo: "sergical/skill-studio",
                commentBody: "Fix this",
                authorHasWriteAccess,
                isBotAuthor,
              },
            },
          };
          const decision = intakeWebhook(input);
          if (setupKind !== "ready") {
            expect(decision).toEqual({
              kind: "drop",
              deliveryId: asDeliveryId("gh-1"),
              reason: "setup_not_ready",
            });
          } else if (branchStage !== "prod") {
            expect(decision).toEqual({
              kind: "drop",
              deliveryId: asDeliveryId("gh-1"),
              reason: "wrong_stage",
            });
          } else if (isBotAuthor) {
            expect(decision).toEqual({
              kind: "drop",
              deliveryId: asDeliveryId("gh-1"),
              reason: "self_comment",
            });
          } else if (authorHasWriteAccess) {
            expect(decision.kind).toBe("deliver");
          } else {
            expect(decision).toEqual({
              kind: "drop",
              deliveryId: asDeliveryId("gh-1"),
              reason: "unauthorized_commenter",
            });
          }
        }
      ),
      { numRuns: 100 }
    );
  });
});
