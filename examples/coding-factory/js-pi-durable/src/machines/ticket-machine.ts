import { formatMicrosToUsd } from "../core/factory-config.ts";
import {
  addUsdMicros,
  asUsdMicros,
  ZERO_USD_MICROS,
} from "../core/factory-types.ts";
import type {
  CapacityRequestId,
  CommandId,
  DeliveryId,
  ReconcileSnapshot,
  TicketKey,
  UsdMicros,
} from "../core/factory-types.ts";
import { hasText } from "../core/text.ts";
import type { CapacityCommand, CapacityRequest } from "./capacity-machine.ts";
import {
  formatCapacityRequestId,
  formatMoneyCommandId,
  formatTicketCommandId,
} from "./command-id.ts";
import { createFixLoopState, fixLoopMachine } from "./fix-loop-machine.ts";
import type { FixLoopGoal, FixLoopState } from "./fix-loop-machine.ts";
import { createStateMachine } from "./machine-table.ts";
import type { MachineTransition } from "./machine-table.ts";

/** All persisted lifecycle states of one ticket (PRD section 6.1). */
export type TicketStateKind =
  | "none"
  | "waiting"
  | "triaging"
  | "fixing"
  | "pr_open"
  | "reported"
  | "declined"
  | "merged"
  | "resolved"
  | "abandoned"
  | "stuck";

/** Resume targets when a ticket leaves waiting or stuck back into active work. */
export type TicketResumeStateKind =
  | "waiting_triage"
  | "waiting_slot_and_spend"
  | "triaging"
  | "fixing"
  | "pr_open"
  | "reported"
  | "declined"
  | "abandoned"
  | "merged"
  | "resolved";

/** Concrete command descriptor stored when a ticket pauses in waiting or stuck. */
export type ResumableCommandSpec =
  | { readonly kind: "triage_gather_and_run" }
  | { readonly kind: "run_triager"; readonly hint?: string }
  | {
      readonly kind: "claim_and_fix";
      readonly goal: FixLoopGoal;
      readonly round: number;
      readonly hint?: string;
    }
  | {
      readonly kind: "run_fixer";
      readonly goal: FixLoopGoal;
      readonly round: number;
      readonly review?: string;
      readonly ciOrPrFeedback?: string;
      readonly hint?: string;
    }
  | {
      readonly kind: "run_reviewer";
      readonly hint?: string;
      readonly commitSha: string;
      readonly round: number;
    }
  | {
      readonly kind: "push_branch";
      readonly commitSha: string;
      readonly round: number;
      readonly afterPush?: ResumableCommandSpec;
      readonly afterPushFixLoop?: FixLoopState;
    }
  | { readonly kind: "start_sandbox"; readonly next: ResumableCommandSpec }
  | {
      readonly kind: "stop_sandbox";
      readonly commandId?: CommandId;
    }
  | {
      readonly kind: "open_pr";
      readonly prTitle: string;
      readonly prSummary: string;
      readonly commandId?: CommandId;
    }
  | {
      readonly kind: "note_issue";
      readonly body: string;
      readonly commandId?: CommandId;
    }
  | { readonly kind: "claim_issue"; readonly commandId?: CommandId }
  | { readonly kind: "close_pr"; readonly commandId?: CommandId }
  | { readonly kind: "delete_branch"; readonly commandId?: CommandId };

/** Default per-attempt spend budget ($5 in microdollars) matching PRD section 8. */
export const DEFAULT_TICKET_BUDGET_MICROS = asUsdMicros(5_000_000);

/** Persistent JSON-serializable state for one Ticket Durable Object. */
export interface TicketState {
  readonly kind: TicketStateKind;
  readonly ticketKey: TicketKey;
  readonly attempt: number;
  readonly commandSeq: number;
  readonly hasSlot: boolean;
  readonly slotGrantId?: CapacityRequestId;
  readonly hasOpenPr: boolean;
  readonly hasBranch: boolean;
  readonly sandboxActive: boolean;
  readonly pendingStopSandboxAfterPush: boolean;
  readonly budgetLimitMicros: UsdMicros;
  readonly budgetSpentMicros: UsdMicros;
  readonly triggerDeliveryId?: DeliveryId;
  readonly lastCommitSha?: string;
  readonly lastFixRound: number;
  readonly triageVerdict?: FixLoopGoal;
  readonly targetRepo?: string;
  readonly previousFixContext?: string;
  readonly previousDetection?: string;
  readonly eventNotBefore?: string;
  readonly prNumber?: number;
  readonly prOpenPending?: boolean;
  readonly openPrDispatchedUnconfirmed?: boolean;
  readonly unconfirmedPriorPr?: boolean;
  readonly retiredPrKeys?: readonly string[];
  readonly branchMayExist?: boolean;
  readonly prTitle?: string;
  readonly prSummary?: string;
  readonly pendingCapacityRequestId?: CapacityRequestId;
  readonly pendingTriager?: {
    readonly reservationId: CapacityRequestId;
    readonly hint?: string;
  };
  readonly pendingResumeHint?: string;
  readonly bundledReservation?: {
    readonly reservationId: CapacityRequestId;
    readonly accruedCostMicros: UsdMicros;
  };
  readonly afterPush?: {
    readonly next: ResumableCommandSpec;
    readonly fixLoop?: FixLoopState;
  };
  readonly fixLoop?: FixLoopState;
  readonly waitingFor?: "triage" | "slot_and_spend" | "mid_step";
  readonly resumeState?: TicketResumeStateKind;
  readonly stoppedAt?: ResumableCommandSpec;
  readonly afterSandbox?: ResumableCommandSpec;
  readonly deferredResumeCommands?: readonly ResumableCommandSpec[];
  readonly queuedAfterCleanup?: {
    readonly waitFor: "all_cleanup" | "stop_sandbox";
    readonly event: TicketEvent;
    readonly triggerDeliveryId?: DeliveryId;
  };
  readonly stoppedFixLoop?: FixLoopState;
  readonly needsSlotOnGrant?: boolean;
  readonly stuckReason?: string;
}

/** All events consumed by the Ticket state machine (webhooks + command result events). */
export type TicketEvent =
  | {
      readonly kind: "alert_fired";
      readonly eventNotBefore?: string;
      readonly issueUrl: string;
      readonly title: string;
      /** The source's rule that handed the issue over, such as a Sentry alert's name. */
      readonly handedOffBy?: string;
    }
  | {
      readonly kind: "assigned";
      readonly issueUrl?: string;
      readonly title?: string;
      readonly comment?: string;
    }
  | {
      readonly kind: "capacity_granted";
      readonly requestId: CapacityRequestId;
      readonly slotGrantId?: CapacityRequestId;
      readonly reservationId?: CapacityRequestId;
    }
  | { readonly kind: "evidence_gathered" }
  | {
      readonly kind: "triaged";
      readonly verdict: "fix" | "instrument" | "report" | "decline";
      readonly summary: string;
      readonly targetRepo?: string;
      readonly findings?: string;
      readonly reason?: string;
    }
  | { readonly kind: "sandbox_ready" }
  | { readonly kind: "change_submitted"; readonly commitSha: string }
  | { readonly kind: "pushed" }
  | {
      readonly kind: "reviewer_passed";
      readonly prTitle: string;
      readonly prSummary: string;
    }
  | {
      readonly kind: "reviewer_sent_back";
      readonly review: string;
      readonly pause?: boolean;
    }
  | {
      readonly kind: "ci_failed";
      readonly logExcerpt: string;
      readonly checkSuiteId: number;
      readonly repo?: string;
      readonly headSha?: string;
    }
  | {
      readonly kind: "changes_requested";
      readonly comment: string;
      readonly prNumber: number;
      readonly repo?: string;
    }
  | {
      readonly kind: "pr_merged";
      readonly prNumber?: number;
      readonly mergeCommitSha?: string;
      readonly mergedAt?: string;
      readonly repo?: string;
    }
  | {
      readonly kind: "pr_closed";
      readonly prNumber?: number;
      readonly repo?: string;
    }
  | { readonly kind: "issue_resolved" }
  | { readonly kind: "issue_resolved_without_merged_pr" }
  | {
      readonly kind: "issue_regressed";
      readonly previousDetection?: string;
      readonly eventNotBefore?: string;
    }
  | { readonly kind: "issue_ignored" }
  | { readonly kind: "issue_commented"; readonly comment: string }
  | {
      readonly kind: "budget_spent";
      readonly summary: string;
      readonly resumeState?: TicketResumeStateKind;
      readonly stoppedAt?: ResumableCommandSpec;
      readonly stoppedFixLoop?: FixLoopState;
    }
  | {
      readonly kind: "command_needs_you";
      readonly reason: string;
      readonly failedCommand?: ResumableCommandSpec;
    };

/** Estimated spend lookup per paid resource used when asking Capacity before paid runs. */
export type AgentCostEstimates = Readonly<
  Record<"triager" | "fixer" | "reviewer" | "sandbox", UsdMicros>
>;

/** Default starting spend estimates (microdollars) before span averages exist. */
export const DEFAULT_AGENT_COST_ESTIMATES: AgentCostEstimates = {
  triager: asUsdMicros(100_000),
  fixer: asUsdMicros(1_500_000),
  reviewer: asUsdMicros(400_000),
  sandbox: asUsdMicros(50_000),
};

/** Idempotent side-effect commands emitted by the Ticket state machine (PRD sections 6.1, 6.6, 6.7). */
export type TicketCommand =
  | {
      readonly kind: "request_capacity";
      readonly commandId: CommandId;
      readonly request: CapacityRequest;
    }
  | {
      readonly kind: "gather_evidence";
      readonly commandId: CommandId;
      readonly ticketKey: TicketKey;
    }
  | {
      readonly kind: "run_triager";
      readonly commandId: CommandId;
      readonly reservationId: CapacityRequestId;
      readonly ticketKey: TicketKey;
      readonly attempt: number;
      readonly deliveryId?: DeliveryId;
      readonly previousFixContext?: string;
      readonly hint?: string;
    }
  | {
      readonly kind: "claim_issue";
      readonly commandId: CommandId;
      readonly ticketKey: TicketKey;
    }
  | {
      readonly kind: "start_sandbox";
      readonly commandId: CommandId;
      readonly reservationId: CapacityRequestId;
      readonly ticketKey: TicketKey;
      readonly hasExistingBranch: boolean;
      readonly bundledWithNext?: boolean;
    }
  | {
      readonly kind: "stop_sandbox";
      readonly commandId: CommandId;
      readonly ticketKey: TicketKey;
    }
  | {
      readonly kind: "run_fixer";
      readonly commandId: CommandId;
      readonly reservationId: CapacityRequestId;
      readonly ticketKey: TicketKey;
      readonly attempt: number;
      readonly deliveryId?: DeliveryId;
      readonly goal: FixLoopGoal;
      readonly round: number;
      readonly review?: string;
      readonly ciOrPrFeedback?: string;
      readonly hint?: string;
    }
  | {
      readonly kind: "push_branch";
      readonly commandId: CommandId;
      readonly ticketKey: TicketKey;
      readonly commitSha?: string;
      readonly round: number;
      readonly purpose: "round" | "save_stuck";
    }
  | {
      readonly kind: "run_reviewer";
      readonly hint?: string;
      readonly commandId: CommandId;
      readonly reservationId: CapacityRequestId;
      readonly ticketKey: TicketKey;
      readonly attempt: number;
      readonly deliveryId?: DeliveryId;
      readonly commitSha: string;
      readonly round: number;
    }
  | {
      readonly kind: "open_pr";
      readonly commandId: CommandId;
      readonly ticketKey: TicketKey;
      readonly prTitle: string;
      readonly prSummary: string;
    }
  | {
      readonly kind: "close_pr";
      readonly commandId: CommandId;
      readonly ticketKey: TicketKey;
    }
  | {
      readonly kind: "delete_branch";
      readonly commandId: CommandId;
      readonly ticketKey: TicketKey;
    }
  | {
      readonly kind: "note_issue";
      readonly commandId: CommandId;
      readonly ticketKey: TicketKey;
      readonly body: string;
    }
  | {
      readonly kind: "reconcile";
      readonly commandId: CommandId;
      readonly ticketKey: TicketKey;
    }
  | {
      readonly kind: "stop_agent";
      readonly commandId: CommandId;
      readonly targetCommandId: CommandId;
    }
  | {
      readonly kind: "report_factory_error";
      readonly commandId: CommandId;
      readonly ticketKey: TicketKey;
      readonly reason: string;
    }
  | {
      readonly kind: "settle_capacity";
      readonly commandId: CommandId;
      readonly reservationId: CapacityRequestId;
      readonly actualMicros: UsdMicros;
    }
  | {
      readonly kind: "release_capacity";
      readonly commandId: CommandId;
      readonly reservationId: CapacityRequestId;
    }
  | {
      readonly kind: "release_slot";
      readonly commandId: CommandId;
      readonly slotGrantId: CapacityRequestId;
    }
  | {
      readonly kind: "cancel_capacity_request";
      readonly commandId: CommandId;
      readonly requestId: CapacityRequestId;
    }
  | {
      readonly kind: "collect_capacity";
      readonly commandId: CommandId;
      readonly targetCommandId: CommandId;
      readonly reservationId: CapacityRequestId;
      readonly priorCostMicros?: UsdMicros;
    };

/** Creates the initial unstarted state for a ticket key. */
export const createInitialTicketState = (
  ticketKey: TicketKey,
  options?: { readonly budgetLimitMicros?: UsdMicros }
): TicketState => ({
  kind: "none",
  ticketKey,
  attempt: 0,
  commandSeq: 0,
  hasSlot: false,
  hasOpenPr: false,
  hasBranch: false,
  sandboxActive: false,
  pendingStopSandboxAfterPush: false,
  budgetLimitMicros: options?.budgetLimitMicros ?? DEFAULT_TICKET_BUDGET_MICROS,
  budgetSpentMicros: ZERO_USD_MICROS,
  lastFixRound: 0,
});

const isMoneyCommandKind = (kind: TicketCommand["kind"]): boolean =>
  kind === "settle_capacity" ||
  kind === "release_capacity" ||
  kind === "release_slot" ||
  kind === "cancel_capacity_request" ||
  kind === "collect_capacity";

export type CapacityOperation = Extract<
  TicketCommand,
  {
    kind:
      | "request_capacity"
      | "settle_capacity"
      | "release_capacity"
      | "release_slot"
      | "cancel_capacity_request"
      | "collect_capacity";
  }
>;
export const isCapacityOperation = (
  command: TicketCommand
): command is CapacityOperation =>
  command.kind === "request_capacity" || isMoneyCommandKind(command.kind);
const isPaidCommand = (
  command: TicketCommand
): command is Extract<
  TicketCommand,
  { readonly reservationId: CapacityRequestId }
> &
  Extract<
    TicketCommand,
    {
      readonly kind:
        | "run_triager"
        | "run_fixer"
        | "run_reviewer"
        | "start_sandbox";
    }
  > =>
  command.kind === "run_triager" ||
  command.kind === "run_fixer" ||
  command.kind === "run_reviewer" ||
  command.kind === "start_sandbox";

const nextSeq = (state: TicketState): number => state.commandSeq + 1;

const buildCapacityWaitTransition = (
  baseState: TicketState,
  options: {
    readonly waitingFor: "triage" | "slot_and_spend" | "mid_step";
    readonly requestKind: "triage" | "slot_and_spend" | "spend" | "slot";
    readonly needsSlot: boolean;
    readonly estimatedMicros: UsdMicros;
    readonly resumeState?: TicketResumeStateKind;
    readonly stoppedAt?: ResumableCommandSpec;
    readonly stoppedFixLoop?: FixLoopState;
    readonly needsSlotOnGrant?: boolean;
    readonly extraCommands?: readonly TicketCommand[];
  }
): MachineTransition<TicketState, TicketCommand> => {
  const seq = nextSeq(baseState);
  const requestId = formatCapacityRequestId(
    baseState.ticketKey,
    baseState.attempt,
    options.requestKind,
    seq
  );
  const commandId = formatTicketCommandId(
    baseState.ticketKey,
    baseState.attempt,
    `capacity_${options.requestKind}`,
    seq
  );

  const requestCommand: TicketCommand = {
    kind: "request_capacity",
    commandId,
    request: {
      requestId,
      ticketKey: baseState.ticketKey,
      needsSlot: options.needsSlot,
      estimatedMicros: options.estimatedMicros,
    },
  };

  return {
    next: {
      ...baseState,
      kind: "waiting",
      commandSeq: seq,
      pendingCapacityRequestId: requestId,
      bundledReservation: undefined,
      waitingFor: options.waitingFor,
      resumeState: options.resumeState,
      stoppedAt: options.stoppedAt,
      stoppedFixLoop: options.stoppedFixLoop,
      needsSlotOnGrant: options.needsSlotOnGrant,
      stuckReason: undefined,
    },
    commands: [...(options.extraCommands ?? []), requestCommand],
  };
};

const matchesActiveRepo = (
  state: TicketState,
  repo: string | undefined
): boolean =>
  !hasText(state.targetRepo) || !hasText(repo) || state.targetRepo === repo;

const formatPrIdentityKey = (
  repo: string | undefined,
  prNumber: number
): string => `${repo ?? ""}:${prNumber}`;

const matchesActiveCommit = (
  state: TicketState,
  headSha: string | undefined
): boolean => {
  if (!hasText(state.lastCommitSha)) {
    return true;
  }
  return headSha !== undefined && headSha === state.lastCommitSha;
};

const hasUnfulfilledCapacityRequest = (state: TicketState): boolean =>
  Boolean(
    state.pendingCapacityRequestId &&
    !(
      state.queuedAfterCleanup?.event.kind === "capacity_granted" &&
      state.queuedAfterCleanup.event.requestId ===
        state.pendingCapacityRequestId
    )
  );

const needsReconcileForUnconfirmedPr = (state: TicketState): boolean =>
  !state.hasOpenPr &&
  state.prNumber === undefined &&
  Boolean(state.unconfirmedPriorPr) &&
  (state.kind === "pr_open" || Boolean(state.prOpenPending));

const isRetiredPr = (
  state: TicketState,
  event: { readonly prNumber?: number; readonly repo?: string }
): boolean => {
  if (event.prNumber !== undefined) {
    const effectiveRepo = event.repo ?? state.targetRepo;
    const exactKey = formatPrIdentityKey(effectiveRepo, event.prNumber);
    const bareKey = formatPrIdentityKey(undefined, event.prNumber);
    if (
      state.retiredPrKeys?.includes(exactKey) === true ||
      (!hasText(effectiveRepo) &&
        state.retiredPrKeys?.some((key) =>
          key.endsWith(`:${event.prNumber}`)
        ) === true) ||
      (hasText(effectiveRepo) &&
        !hasText(state.targetRepo) &&
        state.retiredPrKeys?.includes(bareKey) === true)
    ) {
      return true;
    }
  }
  return false;
};

const matchesActivePr = (
  state: TicketState,
  event: { readonly prNumber?: number; readonly repo?: string },
  options?: { readonly allowPendingOpenPr?: boolean }
): boolean => {
  if (!matchesActiveRepo(state, event.repo)) {
    return false;
  }
  if (isRetiredPr(state, event)) {
    return false;
  }
  const hasPr =
    state.hasOpenPr ||
    (Boolean(options?.allowPendingOpenPr) &&
      (state.kind === "pr_open" || Boolean(state.prOpenPending)) &&
      state.unconfirmedPriorPr !== true);
  if (!hasPr) {
    return false;
  }
  if (
    state.prNumber !== undefined &&
    (event.prNumber === undefined || event.prNumber !== state.prNumber)
  ) {
    return false;
  }
  return true;
};

const appendRetiredPrKey = (
  existing: readonly string[] | undefined,
  repo: string | undefined,
  prNumber: number | undefined
): readonly string[] | undefined => {
  if (prNumber === undefined) {
    return existing;
  }
  const key = formatPrIdentityKey(repo, prNumber);
  if (existing?.includes(key) === true) {
    return existing;
  }
  return existing ? [...existing, key] : [key];
};

const collectPendingCleanupSpecs = (
  state: TicketState
): readonly ResumableCommandSpec[] => {
  const specs: ResumableCommandSpec[] = [];
  if (state.stoppedAt) {
    specs.push(state.stoppedAt);
  }
  if (state.deferredResumeCommands) {
    specs.push(...state.deferredResumeCommands);
  }
  return specs;
};

const isCleanupCommandKind = (kind: string): boolean =>
  kind === "stop_sandbox" || kind === "close_pr" || kind === "delete_branch";

const stoppedFixCommand = (state: TicketState): ResumableCommandSpec => {
  const { fixLoop } = state;
  if (fixLoop?.kind === "reviewing") {
    return {
      kind: "run_reviewer",
      commitSha: fixLoop.commitSha,
      round: fixLoop.round,
    };
  }
  if (fixLoop?.kind === "pushing") {
    return {
      kind: "push_branch",
      commitSha: fixLoop.commitSha,
      round: fixLoop.round,
      ...(state.afterPush
        ? {
            afterPush: state.afterPush.next,
            afterPushFixLoop: state.afterPush.fixLoop,
          }
        : {}),
    };
  }
  return {
    kind: "run_fixer",
    goal:
      fixLoop?.kind === "writing"
        ? fixLoop.goal
        : (state.triageVerdict ?? "fix"),
    round: fixLoop?.round ?? Math.max(1, state.lastFixRound),
    review: fixLoop?.kind === "writing" ? fixLoop.feedback : undefined,
  };
};

const buildStoppedAtFromState = (state: TicketState): ResumableCommandSpec => {
  if (state.kind === "fixing" && state.afterSandbox) {
    return state.afterSandbox;
  }
  if (state.stoppedAt) {
    return state.stoppedAt.kind === "start_sandbox"
      ? state.stoppedAt.next
      : state.stoppedAt;
  }
  switch (state.kind) {
    case "waiting": {
      if (state.waitingFor === "slot_and_spend") {
        return {
          kind: "claim_and_fix",
          goal: state.triageVerdict ?? "fix",
          round: 1,
        };
      }
      return { kind: "triage_gather_and_run" };
    }
    case "triaging": {
      return { kind: "run_triager" };
    }
    case "fixing": {
      return stoppedFixCommand(state);
    }
    case "pr_open": {
      return {
        kind: "open_pr",
        prTitle: state.prTitle ?? `Fixes ${state.ticketKey}`,
        prSummary: state.prSummary ?? "Automated fix",
      };
    }
    case "reported": {
      return { kind: "note_issue", body: "Factory findings report" };
    }
    case "declined": {
      return { kind: "note_issue", body: "Factory declined issue" };
    }
    case "abandoned": {
      return { kind: "close_pr" };
    }
    case "merged":
    case "none":
    case "resolved":
    case "stuck": {
      return { kind: "triage_gather_and_run" };
    }
    default: {
      throw new Error("Unexpected command or state");
    }
  }
};

const computeResumeTarget = (state: TicketState): TicketResumeStateKind => {
  if (state.kind === "waiting") {
    if (state.waitingFor === "triage") {
      return "waiting_triage";
    }
    if (state.waitingFor === "slot_and_spend") {
      return "waiting_slot_and_spend";
    }
    return state.resumeState ?? "fixing";
  }
  if (state.kind === "stuck") {
    return state.resumeState ?? "fixing";
  }
  if (state.kind === "none") {
    return "waiting_triage";
  }
  return state.kind;
};

const withHint = (
  spec: ResumableCommandSpec,
  hint: string | undefined
): ResumableCommandSpec => {
  if (!hasText(hint)) {
    return spec;
  }
  if (spec.kind === "push_branch" && spec.afterPush) {
    return { ...spec, afterPush: withHint(spec.afterPush, hint) };
  }
  if (
    spec.kind === "run_triager" ||
    spec.kind === "run_fixer" ||
    spec.kind === "claim_and_fix" ||
    spec.kind === "run_reviewer"
  ) {
    return { ...spec, hint };
  }
  return spec;
};

const releasePendingCapacity = (state: TicketState): TicketCommand[] => {
  const commands: TicketCommand[] = [];

  if (hasUnfulfilledCapacityRequest(state) && state.pendingCapacityRequestId) {
    commands.push({
      kind: "cancel_capacity_request",
      commandId: formatMoneyCommandId(state.pendingCapacityRequestId, "cancel"),
      requestId: state.pendingCapacityRequestId,
    });
  }

  if (state.pendingTriager) {
    commands.push({
      kind: "release_capacity",
      commandId: formatMoneyCommandId(
        state.pendingTriager.reservationId,
        "release"
      ),
      reservationId: state.pendingTriager.reservationId,
    });
  }
  return commands;
};
const transitionToStuck = (
  state: TicketState,
  reason: string,
  noteBody: string,
  options: {
    readonly failedCommand?: ResumableCommandSpec;
    readonly pushBranchIfPresent?: boolean;
    readonly overrideResumeState?: TicketResumeStateKind;
    readonly overrideStoppedAt?: ResumableCommandSpec;
    readonly overrideStoppedFixLoop?: FixLoopState;
  }
): MachineTransition<TicketState, TicketCommand> => {
  let seq = nextSeq(state);
  const allocSeq = () => {
    const current = seq;
    seq += 1;
    return current;
  };
  const commands = releasePendingCapacity(state);

  const commitToPush =
    state.fixLoop?.kind === "pushing" || state.fixLoop?.kind === "reviewing"
      ? state.fixLoop.commitSha
      : state.lastCommitSha;
  const shouldPushBeforeStop = Boolean(
    options.pushBranchIfPresent === true &&
    state.sandboxActive &&
    (state.hasBranch || commitToPush)
  );
  const keepSandboxForFailedPush =
    state.sandboxActive && options.failedCommand?.kind === "push_branch";
  if (shouldPushBeforeStop) {
    // Wait for push acknowledgement before stopping the sandbox container (disk is lost on stop).
    commands.push({
      kind: "push_branch",
      commandId: formatTicketCommandId(
        state.ticketKey,
        state.attempt,
        "push_stuck",
        allocSeq()
      ),
      ticketKey: state.ticketKey,
      commitSha: commitToPush,
      round: state.fixLoop?.round ?? state.lastFixRound,
      purpose: "save_stuck",
    });
  } else if (state.sandboxActive && !keepSandboxForFailedPush) {
    commands.push({
      kind: "stop_sandbox",
      commandId: formatTicketCommandId(
        state.ticketKey,
        state.attempt,
        "stop_sandbox",
        allocSeq()
      ),
      ticketKey: state.ticketKey,
    });
  }

  let nextHasSlot = state.hasSlot;
  let nextSlotGrantId = state.slotGrantId;
  if (!state.hasOpenPr && state.hasSlot && state.slotGrantId) {
    commands.push({
      kind: "release_slot",
      commandId: formatMoneyCommandId(state.slotGrantId, "release_slot"),
      slotGrantId: state.slotGrantId,
    });
    nextHasSlot = false;
    nextSlotGrantId = undefined;
  }

  commands.push({
    kind: "note_issue",
    commandId: formatTicketCommandId(
      state.ticketKey,
      state.attempt,
      "note_stuck",
      seq
    ),
    ticketKey: state.ticketKey,
    body: noteBody,
  });

  const continuation = () => {
    const stoppedLoop = () => {
      if (state.kind === "fixing") {
        return state.fixLoop;
      }
      return state.kind === "waiting" ? state.stoppedFixLoop : undefined;
    };
    const stoppedFixLoop = options.overrideStoppedFixLoop ?? stoppedLoop();
    const preserveWaitingWorkAcrossStopFailure = Boolean(
      options.failedCommand?.kind === "stop_sandbox" &&
      state.kind === "waiting" &&
      state.stoppedAt
    );
    const nextStoppedAt =
      preserveWaitingWorkAcrossStopFailure && state.stoppedAt
        ? state.stoppedAt
        : (options.overrideStoppedAt ??
          options.failedCommand ??
          buildStoppedAtFromState(state));
    const nextDeferred = preserveWaitingWorkAcrossStopFailure
      ? appendDeferredSpec(
          state.deferredResumeCommands,
          options.failedCommand,
          nextStoppedAt
        )
      : state.deferredResumeCommands;
    return { nextStoppedAt, nextDeferred, stoppedFixLoop };
  };
  const {
    nextStoppedAt: resumeAt,
    nextDeferred: deferred,
    stoppedFixLoop: savedLoop,
  } = continuation();

  return {
    next: {
      ...state,
      kind: "stuck",
      commandSeq: seq,
      hasSlot: nextHasSlot,
      slotGrantId: nextSlotGrantId,
      hasBranch: state.hasBranch,
      sandboxActive: shouldPushBeforeStop || keepSandboxForFailedPush,
      pendingStopSandboxAfterPush: shouldPushBeforeStop,
      pendingCapacityRequestId: undefined,
      pendingTriager: undefined,
      pendingResumeHint: undefined,
      bundledReservation: undefined,
      afterPush: undefined,
      waitingFor: undefined,
      needsSlotOnGrant: undefined,
      afterSandbox: undefined,
      queuedAfterCleanup: undefined,
      deferredResumeCommands: deferred,
      resumeState: options.overrideResumeState ?? computeResumeTarget(state),
      stoppedAt: resumeAt,
      stoppedFixLoop: savedLoop,
      stuckReason: reason,
    },
    commands,
  };
};

const hasPrToClose = (state: TicketState) =>
  state.hasOpenPr || state.kind === "pr_open" || state.prOpenPending === true;
const transitionToAbandoned = (
  state: TicketState,
  noteBody?: string,
  eventPrNumber?: number,
  eventRepo?: string
): MachineTransition<TicketState, TicketCommand> => {
  let seq = nextSeq(state);
  const allocSeq = () => {
    const current = seq;
    seq += 1;
    return current;
  };

  const commands = releasePendingCapacity(state);

  if (state.sandboxActive) {
    commands.push({
      kind: "stop_sandbox",
      commandId: formatTicketCommandId(
        state.ticketKey,
        state.attempt,
        "stop_sandbox",
        allocSeq()
      ),
      ticketKey: state.ticketKey,
    });
  }

  if (hasPrToClose(state)) {
    commands.push({
      kind: "close_pr",
      commandId: formatTicketCommandId(
        state.ticketKey,
        state.attempt,
        "close_pr",
        allocSeq()
      ),
      ticketKey: state.ticketKey,
    });
  }

  if (state.hasSlot && state.slotGrantId) {
    commands.push({
      kind: "release_slot",
      commandId: formatMoneyCommandId(state.slotGrantId, "release_slot"),
      slotGrantId: state.slotGrantId,
    });
  }

  if (state.hasBranch || state.branchMayExist === true) {
    commands.push({
      kind: "delete_branch",
      commandId: formatTicketCommandId(
        state.ticketKey,
        state.attempt,
        "delete_branch",
        allocSeq()
      ),
      ticketKey: state.ticketKey,
    });
  }

  // Re-emit unacknowledged cleanup captured across stuck/waiting transitions.
  for (const spec of collectPendingCleanupSpecs(state)) {
    if (
      isCleanupCommandKind(spec.kind) &&
      !commands.some((cmd) => cmd.kind === spec.kind)
    ) {
      const cmd = specToDirectCommand(state, spec, "note_abandoned", allocSeq);
      if (cmd) {
        commands.push(cmd);
      }
    }
  }

  if (hasText(noteBody)) {
    commands.push({
      kind: "note_issue",
      commandId: formatTicketCommandId(
        state.ticketKey,
        state.attempt,
        "note_abandoned",
        allocSeq()
      ),
      ticketKey: state.ticketKey,
      body: noteBody,
    });
  }

  const abandonedUnconfirmedPr =
    state.prNumber === undefined &&
    eventPrNumber === undefined &&
    (state.hasOpenPr || Boolean(state.openPrDispatchedUnconfirmed));

  return {
    next: {
      ...state,
      kind: "abandoned",
      commandSeq: seq,
      hasSlot: false,
      slotGrantId: undefined,
      hasOpenPr: false,
      prOpenPending: false,
      openPrDispatchedUnconfirmed: false,
      unconfirmedPriorPr:
        state.unconfirmedPriorPr === true ||
        abandonedUnconfirmedPr ||
        undefined,
      prNumber: undefined,
      retiredPrKeys: appendRetiredPrKey(
        state.retiredPrKeys,
        state.targetRepo ?? eventRepo,
        state.prNumber ?? eventPrNumber
      ),
      hasBranch: false,
      branchMayExist: false,
      sandboxActive: false,
      pendingStopSandboxAfterPush: false,
      pendingCapacityRequestId: undefined,
      pendingTriager: undefined,
      pendingResumeHint: undefined,
      bundledReservation: undefined,
      afterPush: undefined,
      fixLoop: undefined,
      waitingFor: undefined,
      resumeState: undefined,
      stoppedAt: undefined,
      afterSandbox: undefined,
      deferredResumeCommands: undefined,
      queuedAfterCleanup: undefined,
      stoppedFixLoop: undefined,
      needsSlotOnGrant: undefined,
      stuckReason: undefined,
    },
    commands,
  };
};

const transitionToMerged = (
  state: TicketState,
  eventPrNumber?: number,
  eventRepo?: string
): MachineTransition<TicketState, TicketCommand> => {
  let seq = nextSeq(state);
  const allocSeq = () => {
    const current = seq;
    seq += 1;
    return current;
  };

  const commands: TicketCommand[] = [];

  if (state.sandboxActive) {
    commands.push({
      kind: "stop_sandbox",
      commandId: formatTicketCommandId(
        state.ticketKey,
        state.attempt,
        "stop_sandbox",
        allocSeq()
      ),
      ticketKey: state.ticketKey,
    });
  }

  for (const spec of collectPendingCleanupSpecs(state)) {
    if (
      spec.kind === "stop_sandbox" &&
      !commands.some((cmd) => cmd.kind === "stop_sandbox")
    ) {
      const cmd = specToDirectCommand(state, spec, "note_merged", allocSeq);
      if (cmd) {
        commands.push(cmd);
      }
    }
  }

  if (hasUnfulfilledCapacityRequest(state) && state.pendingCapacityRequestId) {
    commands.push({
      kind: "cancel_capacity_request",
      commandId: formatMoneyCommandId(state.pendingCapacityRequestId, "cancel"),
      requestId: state.pendingCapacityRequestId,
    });
  }

  if (state.pendingTriager) {
    commands.push({
      kind: "release_capacity",
      commandId: formatMoneyCommandId(
        state.pendingTriager.reservationId,
        "release"
      ),
      reservationId: state.pendingTriager.reservationId,
    });
  }

  if (state.hasSlot && state.slotGrantId) {
    commands.push({
      kind: "release_slot",
      commandId: formatMoneyCommandId(state.slotGrantId, "release_slot"),
      slotGrantId: state.slotGrantId,
    });
  }

  return {
    next: {
      ...state,
      kind: "merged",
      commandSeq: seq,
      hasSlot: false,
      slotGrantId: undefined,
      hasOpenPr: false,
      prOpenPending: false,
      openPrDispatchedUnconfirmed: false,
      prNumber: undefined,
      retiredPrKeys: appendRetiredPrKey(
        state.retiredPrKeys,
        state.targetRepo ?? eventRepo,
        state.prNumber ?? eventPrNumber
      ),
      branchMayExist: false,
      sandboxActive: false,
      pendingStopSandboxAfterPush: false,
      pendingCapacityRequestId: undefined,
      pendingTriager: undefined,
      pendingResumeHint: undefined,
      bundledReservation: undefined,
      afterPush: undefined,
      fixLoop: undefined,
      waitingFor: undefined,
      resumeState: undefined,
      stoppedAt: undefined,
      afterSandbox: undefined,
      deferredResumeCommands: undefined,
      queuedAfterCleanup: undefined,
      stoppedFixLoop: undefined,
      needsSlotOnGrant: undefined,
      stuckReason: undefined,
      previousFixContext:
        state.prSummary ??
        state.previousFixContext ??
        `Merged attempt ${state.attempt}`,
    },
    commands,
  };
};

const startNewAttemptTriage = (
  state: TicketState,
  estimates: AgentCostEstimates,
  previousFixContext?: string,
  trigger?: Pick<TicketState, "previousDetection" | "eventNotBefore">
): MachineTransition<TicketState, TicketCommand> => {
  const freshBase: TicketState = {
    kind: "waiting",
    ticketKey: state.ticketKey,
    attempt: state.attempt + 1,
    commandSeq: 0,
    hasSlot: false,
    slotGrantId: undefined,
    hasOpenPr: false,
    prOpenPending: false,
    openPrDispatchedUnconfirmed: false,
    unconfirmedPriorPr: state.unconfirmedPriorPr,
    hasBranch: false,
    sandboxActive: false,
    pendingStopSandboxAfterPush: false,
    budgetLimitMicros: state.budgetLimitMicros,
    budgetSpentMicros: ZERO_USD_MICROS,
    triggerDeliveryId: state.triggerDeliveryId,
    lastFixRound: 0,
    triageVerdict: undefined,
    targetRepo: undefined,
    prNumber: undefined,
    retiredPrKeys: state.retiredPrKeys,
    branchMayExist: false,
    previousFixContext,
    ...(hasText(trigger?.previousDetection)
      ? { previousDetection: trigger.previousDetection }
      : {}),
    ...(hasText(trigger?.eventNotBefore)
      ? { eventNotBefore: trigger.eventNotBefore }
      : {}),
    prTitle: undefined,
    prSummary: undefined,
    pendingTriager: undefined,
    pendingResumeHint: undefined,
    afterPush: undefined,
    deferredResumeCommands: undefined,
    queuedAfterCleanup: undefined,
  };

  return buildCapacityWaitTransition(freshBase, {
    waitingFor: "triage",
    requestKind: "triage",
    needsSlot: false,
    estimatedMicros: estimates.triager,
  });
};

const isSameResumableSpec = (
  a: ResumableCommandSpec,
  b: ResumableCommandSpec
): boolean => {
  if (a.kind !== b.kind) {
    return false;
  }
  if ("commandId" in a && "commandId" in b && a.commandId && b.commandId) {
    return a.commandId === b.commandId;
  }
  return true;
};

const appendDeferredSpec = (
  existing: readonly ResumableCommandSpec[] | undefined,
  candidate: ResumableCommandSpec | undefined,
  primary: ResumableCommandSpec | undefined
): readonly ResumableCommandSpec[] | undefined => {
  if (!candidate) {
    return existing;
  }
  if (
    candidate.kind !== "stop_sandbox" &&
    candidate.kind !== "claim_issue" &&
    candidate.kind !== "open_pr" &&
    candidate.kind !== "close_pr" &&
    candidate.kind !== "delete_branch" &&
    candidate.kind !== "note_issue"
  ) {
    return existing;
  }
  if (
    "commandId" in candidate &&
    candidate.commandId?.includes(":note_stuck:") === true
  ) {
    return existing;
  }
  if (primary && isSameResumableSpec(candidate, primary)) {
    return existing;
  }
  if (existing?.some((item) => isSameResumableSpec(item, candidate)) === true) {
    return existing;
  }
  return existing ? [...existing, candidate] : [candidate];
};

const specToDirectCommand = (
  state: TicketState,
  spec: ResumableCommandSpec,
  fallbackNoteTag: string,
  allocateSeq: () => number
): TicketCommand | undefined => {
  const directId = (existing: CommandId | undefined, tag: string) =>
    existing ??
    formatTicketCommandId(state.ticketKey, state.attempt, tag, allocateSeq());
  switch (spec.kind) {
    case "open_pr": {
      return {
        kind: "open_pr",
        commandId: directId(spec.commandId, "open_pr"),
        ticketKey: state.ticketKey,
        prTitle: spec.prTitle || (state.prTitle ?? `Fixes ${state.ticketKey}`),
        prSummary: spec.prSummary || (state.prSummary ?? "Automated fix"),
      };
    }
    case "note_issue": {
      return {
        kind: "note_issue",
        commandId: directId(spec.commandId, fallbackNoteTag),
        ticketKey: state.ticketKey,
        body: spec.body,
      };
    }
    case "claim_issue": {
      return {
        kind: "claim_issue",
        commandId: directId(spec.commandId, "claim"),
        ticketKey: state.ticketKey,
      };
    }
    case "close_pr": {
      return {
        kind: "close_pr",
        commandId: directId(spec.commandId, "close_pr"),
        ticketKey: state.ticketKey,
      };
    }
    case "delete_branch": {
      return {
        kind: "delete_branch",
        commandId: directId(spec.commandId, "delete_branch"),
        ticketKey: state.ticketKey,
      };
    }
    case "stop_sandbox": {
      return {
        kind: "stop_sandbox",
        commandId: directId(spec.commandId, "stop_sandbox"),
        ticketKey: state.ticketKey,
      };
    }
    case "claim_and_fix":
    case "push_branch":
    case "run_fixer":
    case "run_reviewer":
    case "run_triager":
    case "start_sandbox":
    case "triage_gather_and_run": {
      return undefined;
    }
    default: {
      throw new Error("Unexpected command or state");
    }
  }
};

const appendDeferredDirectCommands = (
  state: TicketState,
  commands: TicketCommand[],
  fallbackNoteTag: string,
  allocateSeq: () => number
): void => {
  const seenIds = new Set(commands.map((cmd) => cmd.commandId));
  for (const spec of state.deferredResumeCommands ?? []) {
    if (spec.kind === "open_pr" && state.hasOpenPr) {
      continue;
    }
    const cmd = specToDirectCommand(state, spec, fallbackNoteTag, allocateSeq);
    if (cmd && !seenIds.has(cmd.commandId)) {
      seenIds.add(cmd.commandId);
      commands.push(cmd);
    }
  }
};

const executeResumedCommand = (
  state: TicketState,
  resumeState: TicketResumeStateKind,
  stoppedAt: ResumableCommandSpec,
  reservationId: CapacityRequestId | undefined,
  slotGrantId: CapacityRequestId | undefined
): MachineTransition<TicketState, TicketCommand> => {
  let seq = nextSeq(state);
  const allocSeq = () => {
    const current = seq;
    seq += 1;
    return current;
  };
  const commands: TicketCommand[] = [];
  const nextHasSlot = state.needsSlotOnGrant === true ? true : state.hasSlot;
  const nextSlotGrantId =
    state.needsSlotOnGrant === true ? slotGrantId : state.slotGrantId;

  if (resumeState === "triaging") {
    if (!reservationId) {
      throw new Error(
        `Missing reservationId when resuming triaging for ticket ${state.ticketKey}`
      );
    }
    const pendingHint =
      stoppedAt.kind === "run_triager"
        ? stoppedAt.hint
        : state.pendingResumeHint;
    if (stoppedAt.kind === "triage_gather_and_run") {
      commands.push({
        kind: "gather_evidence",
        commandId: formatTicketCommandId(
          state.ticketKey,
          state.attempt,
          "gather",
          seq
        ),
        ticketKey: state.ticketKey,
      });
    } else {
      commands.push({
        kind: "run_triager",
        commandId: formatTicketCommandId(
          state.ticketKey,
          state.attempt,
          "triager",
          seq
        ),
        reservationId,
        ticketKey: state.ticketKey,
        attempt: state.attempt,
        deliveryId: state.triggerDeliveryId,
        previousFixContext: state.previousFixContext,
        hint: pendingHint,
      });
    }
    return {
      next: {
        ...state,
        kind: "triaging",
        commandSeq: seq,
        hasSlot: nextHasSlot,
        slotGrantId: nextSlotGrantId,
        pendingCapacityRequestId: undefined,
        pendingTriager:
          stoppedAt.kind === "triage_gather_and_run"
            ? { reservationId, hint: pendingHint }
            : undefined,
        pendingResumeHint: undefined,
        waitingFor: undefined,
        resumeState: undefined,
        stoppedAt: undefined,
        deferredResumeCommands: undefined,
        stoppedFixLoop: undefined,
        needsSlotOnGrant: undefined,
      },
      commands,
    };
  }

  const resumeFix = (): MachineTransition<TicketState, TicketCommand> => {
    const goal = state.triageVerdict ?? "fix";
    const fallbackLoop = createFixLoopState(
      goal,
      Math.max(1, state.lastFixRound)
    );
    const resumedLoop = state.stoppedFixLoop ?? fallbackLoop;

    const restartSandbox = (
      spec: Extract<ResumableCommandSpec, { kind: "start_sandbox" }>
    ): MachineTransition<TicketState, TicketCommand> => {
      if (!reservationId) {
        throw new Error(
          `Missing reservationId when starting sandbox for ticket ${state.ticketKey}`
        );
      }
      const afterSandboxSpec: ResumableCommandSpec =
        spec.next.kind === "claim_and_fix"
          ? {
              kind: "run_fixer",
              goal: spec.next.goal,
              round: spec.next.round,
              hint: spec.next.hint,
            }
          : spec.next;

      if (spec.next.kind === "claim_and_fix") {
        commands.push({
          kind: "claim_issue",
          commandId: formatTicketCommandId(
            state.ticketKey,
            state.attempt,
            "claim",
            allocSeq()
          ),
          ticketKey: state.ticketKey,
        });
      }

      commands.push({
        kind: "start_sandbox",
        commandId: formatTicketCommandId(
          state.ticketKey,
          state.attempt,
          "sandbox",
          seq
        ),
        reservationId,
        ticketKey: state.ticketKey,
        hasExistingBranch: state.hasBranch,
        bundledWithNext: afterSandboxSpec.kind !== "push_branch",
      });

      return {
        next: {
          ...state,
          kind: "fixing",
          commandSeq: seq,
          hasSlot: nextHasSlot,
          slotGrantId: nextSlotGrantId,
          sandboxActive: false,
          pendingStopSandboxAfterPush: false,
          lastFixRound: Math.max(state.lastFixRound, resumedLoop.round),
          fixLoop: resumedLoop,
          pendingCapacityRequestId: undefined,
          bundledReservation: undefined,
          waitingFor: undefined,
          resumeState: undefined,
          stoppedAt: undefined,
          afterSandbox: afterSandboxSpec,
          afterPush: undefined,
          deferredResumeCommands: undefined,
          stoppedFixLoop: undefined,
          needsSlotOnGrant: undefined,
        },
        commands,
      };
    };

    if (stoppedAt.kind === "start_sandbox") {
      return restartSandbox(stoppedAt);
    }

    const resumeFixStep = (): void => {
      if (stoppedAt.kind === "push_branch") {
        commands.push({
          kind: "push_branch",
          commandId: stoppedAt.afterPush
            ? formatTicketCommandId(
                state.ticketKey,
                state.attempt,
                "push_resume",
                seq
              )
            : formatTicketCommandId(
                state.ticketKey,
                state.attempt,
                "push",
                stoppedAt.round
              ),
          ticketKey: state.ticketKey,
          commitSha: stoppedAt.commitSha,
          round: stoppedAt.round,
          purpose: "round",
        });
      } else if (stoppedAt.kind === "run_reviewer") {
        if (!reservationId) {
          throw new Error(
            `Missing reservationId when resuming reviewer for ticket ${state.ticketKey}`
          );
        }
        commands.push({
          kind: "run_reviewer",
          commandId: formatTicketCommandId(
            state.ticketKey,
            state.attempt,
            "reviewer",
            stoppedAt.round
          ),
          reservationId,
          ticketKey: state.ticketKey,
          attempt: state.attempt,
          deliveryId: state.triggerDeliveryId,
          commitSha: stoppedAt.commitSha,
          round: stoppedAt.round,
          hint: stoppedAt.hint,
        });
      } else {
        if (!reservationId) {
          throw new Error(
            `Missing reservationId when resuming fixer for ticket ${state.ticketKey}`
          );
        }
        const round =
          stoppedAt.kind === "run_fixer" || stoppedAt.kind === "claim_and_fix"
            ? stoppedAt.round
            : resumedLoop.round;
        commands.push({
          kind: "run_fixer",
          commandId: formatTicketCommandId(
            state.ticketKey,
            state.attempt,
            "fixer",
            round
          ),
          reservationId,
          ticketKey: state.ticketKey,
          attempt: state.attempt,
          deliveryId: state.triggerDeliveryId,
          goal:
            stoppedAt.kind === "run_fixer" || stoppedAt.kind === "claim_and_fix"
              ? stoppedAt.goal
              : goal,
          round,
          review: stoppedAt.kind === "run_fixer" ? stoppedAt.review : undefined,
          ciOrPrFeedback:
            stoppedAt.kind === "run_fixer"
              ? stoppedAt.ciOrPrFeedback
              : undefined,
          hint:
            stoppedAt.kind === "run_fixer" || stoppedAt.kind === "claim_and_fix"
              ? stoppedAt.hint
              : undefined,
        });
      }
    };

    resumeFixStep();

    return {
      next: {
        ...state,
        kind: "fixing",
        commandSeq: seq,
        hasSlot: nextHasSlot,
        slotGrantId: nextSlotGrantId,
        pendingStopSandboxAfterPush: false,
        lastFixRound: Math.max(state.lastFixRound, resumedLoop.round),
        fixLoop: resumedLoop,
        pendingCapacityRequestId: undefined,
        bundledReservation: undefined,
        afterPush:
          stoppedAt.kind === "push_branch" && stoppedAt.afterPush
            ? {
                next: stoppedAt.afterPush,
                fixLoop: stoppedAt.afterPushFixLoop,
              }
            : undefined,
        waitingFor: undefined,
        resumeState: undefined,
        stoppedAt: undefined,
        afterSandbox: undefined,
        deferredResumeCommands: undefined,
        stoppedFixLoop: undefined,
        needsSlotOnGrant: undefined,
      },
      commands,
    };
  };

  if (resumeState === "fixing") {
    return resumeFix();
  }

  const resumePr = (): MachineTransition<TicketState, TicketCommand> => {
    let directSeq = state.commandSeq;
    const allocDirectSeq = () => {
      directSeq += 1;
      return directSeq;
    };
    if (
      stoppedAt.kind === "open_pr" ||
      stoppedAt.kind === "stop_sandbox" ||
      stoppedAt.kind === "note_issue"
    ) {
      const primary = specToDirectCommand(
        state,
        stoppedAt,
        "note_pr_open",
        allocDirectSeq
      );
      if (primary) {
        commands.push(primary);
      }
    } else if (!state.hasOpenPr) {
      const syntheticOpen = specToDirectCommand(
        state,
        {
          kind: "open_pr",
          prTitle: state.prTitle ?? `Fixes ${state.ticketKey}`,
          prSummary: state.prSummary ?? "Automated fix",
        },
        "note_pr_open",
        allocDirectSeq
      );
      if (syntheticOpen) {
        commands.push(syntheticOpen);
      }
    }
    appendDeferredDirectCommands(
      state,
      commands,
      "note_pr_open",
      allocDirectSeq
    );
    return {
      next: {
        ...state,
        kind: "pr_open",
        commandSeq: directSeq,
        hasSlot: nextHasSlot,
        slotGrantId: nextSlotGrantId,
        prOpenPending:
          !state.hasOpenPr &&
          (Boolean(state.prOpenPending) ||
            commands.some((c) => c.kind === "open_pr")),
        pendingCapacityRequestId: undefined,
        bundledReservation: undefined,
        afterPush: undefined,
        waitingFor: undefined,
        resumeState: undefined,
        stoppedAt: undefined,
        deferredResumeCommands: undefined,
        stoppedFixLoop: undefined,
        needsSlotOnGrant: undefined,
      },
      commands,
    };
  };

  if (resumeState === "pr_open") {
    return resumePr();
  }

  const resumeReport = (
    kind: "reported" | "declined" | "resolved" | "merged"
  ): MachineTransition<TicketState, TicketCommand> => {
    let directSeq = state.commandSeq;
    const allocDirectSeq = () => {
      directSeq += 1;
      return directSeq;
    };
    if (stoppedAt.kind === "note_issue" || stoppedAt.kind === "stop_sandbox") {
      const primary = specToDirectCommand(
        state,
        stoppedAt,
        `note_${resumeState}`,
        allocDirectSeq
      );
      if (primary) {
        commands.push(primary);
      }
    } else if (resumeState === "reported" || resumeState === "declined") {
      const syntheticNote = specToDirectCommand(
        state,
        {
          kind: "note_issue",
          body:
            resumeState === "reported"
              ? "Factory findings report"
              : "Factory declined issue",
        },
        `note_${resumeState}`,
        allocDirectSeq
      );
      if (syntheticNote) {
        commands.push(syntheticNote);
      }
    }
    appendDeferredDirectCommands(
      state,
      commands,
      `note_${resumeState}`,
      allocDirectSeq
    );
    return {
      next: {
        ...state,
        kind,
        commandSeq: directSeq,
        pendingCapacityRequestId: undefined,
        bundledReservation: undefined,
        afterPush: undefined,
        waitingFor: undefined,
        resumeState: undefined,
        stoppedAt: undefined,
        deferredResumeCommands: undefined,
        stoppedFixLoop: undefined,
        needsSlotOnGrant: undefined,
      },
      commands,
    };
  };

  if (
    resumeState === "reported" ||
    resumeState === "declined" ||
    resumeState === "resolved" ||
    resumeState === "merged"
  ) {
    return resumeReport(resumeState);
  }

  const resumeCleanup = (): MachineTransition<TicketState, TicketCommand> => {
    let directSeq = state.commandSeq;
    const allocDirectSeq = () => {
      directSeq += 1;
      return directSeq;
    };
    const primary = specToDirectCommand(
      state,
      stoppedAt,
      "note_abandoned",
      allocDirectSeq
    );
    if (primary) {
      commands.push(primary);
    }
    appendDeferredDirectCommands(
      state,
      commands,
      "note_abandoned",
      allocDirectSeq
    );
    return {
      next: {
        ...state,
        kind: "abandoned",
        commandSeq: directSeq,
        pendingCapacityRequestId: undefined,
        bundledReservation: undefined,
        afterPush: undefined,
        waitingFor: undefined,
        resumeState: undefined,
        stoppedAt: undefined,
        deferredResumeCommands: undefined,
        stoppedFixLoop: undefined,
        needsSlotOnGrant: undefined,
      },
      commands,
    };
  };

  if (resumeState === "abandoned") {
    return resumeCleanup();
  }

  return {
    next: {
      ...state,
      kind:
        resumeState === "waiting_triage" ||
        resumeState === "waiting_slot_and_spend"
          ? "waiting"
          : resumeState,
      pendingCapacityRequestId: undefined,
      bundledReservation: undefined,
      afterPush: undefined,
      waitingFor: undefined,
      resumeState: undefined,
      stoppedAt: undefined,
      deferredResumeCommands: undefined,
      stoppedFixLoop: undefined,
      needsSlotOnGrant: undefined,
    },
    commands: [],
  };
};

const createTicketMachine = (
  estimates: AgentCostEstimates = DEFAULT_AGENT_COST_ESTIMATES
) => {
  const handleRegression = (
    state: TicketState,
    event: Extract<
      TicketEvent,
      { readonly kind: "issue_regressed" | "alert_fired" }
    >
  ) => startNewAttemptTriage(state, estimates, state.previousFixContext, event);
  const handleAbandon = (state: TicketState) => transitionToAbandoned(state);
  const handleNeedsYou = (
    state: TicketState,
    event: Extract<TicketEvent, { readonly kind: "command_needs_you" }>
  ) =>
    transitionToStuck(state, event.reason, `Stopped: ${event.reason}`, {
      failedCommand: event.failedCommand,
    });

  return createStateMachine<TicketState, TicketEvent, TicketCommand>({
    table: {
      none: {
        alert_fired: (state, event) =>
          startNewAttemptTriage(state, estimates, undefined, event),
        assigned: (state) => startNewAttemptTriage(state, estimates),
      },

      waiting: {
        capacity_granted: (state, event) => {
          if (state.queuedAfterCleanup?.event.kind === "capacity_granted") {
            return { next: state, commands: [] };
          }
          if (
            state.pendingCapacityRequestId &&
            event.requestId !== state.pendingCapacityRequestId
          ) {
            return null;
          }

          if (state.waitingFor === "triage") {
            if (!event.reservationId) {
              throw new Error(
                `Capacity grant for triage missing reservationId on ticket ${state.ticketKey}`
              );
            }
            const seq = nextSeq(state);
            const gatherCmd: TicketCommand = {
              kind: "gather_evidence",
              commandId: formatTicketCommandId(
                state.ticketKey,
                state.attempt,
                "gather",
                seq
              ),
              ticketKey: state.ticketKey,
            };
            return {
              next: {
                ...state,
                kind: "triaging",
                commandSeq: seq,
                pendingCapacityRequestId: undefined,
                pendingTriager: {
                  reservationId: event.reservationId,
                  hint: state.pendingResumeHint,
                },
                pendingResumeHint: undefined,
                waitingFor: undefined,
              },
              commands: [gatherCmd],
            };
          }

          if (state.waitingFor === "slot_and_spend") {
            if (!event.reservationId || !event.slotGrantId) {
              throw new Error(
                `Capacity grant for slot_and_spend missing slot or reservation on ticket ${state.ticketKey}`
              );
            }
            const seq = nextSeq(state);
            const goal = state.triageVerdict ?? "fix";
            const fixerHint = state.pendingResumeHint;
            const claimCmd: TicketCommand = {
              kind: "claim_issue",
              commandId: formatTicketCommandId(
                state.ticketKey,
                state.attempt,
                "claim",
                seq
              ),
              ticketKey: state.ticketKey,
            };
            const sandboxSeq = seq + 1;
            const sandboxCmd: TicketCommand = {
              kind: "start_sandbox",
              commandId: formatTicketCommandId(
                state.ticketKey,
                state.attempt,
                "sandbox",
                sandboxSeq
              ),
              reservationId: event.reservationId,
              ticketKey: state.ticketKey,
              hasExistingBranch: state.hasBranch,
              bundledWithNext: true,
            };
            return {
              next: {
                ...state,
                kind: "fixing",
                commandSeq: sandboxSeq,
                hasSlot: true,
                slotGrantId: event.slotGrantId,
                sandboxActive: false,
                pendingStopSandboxAfterPush: false,
                lastFixRound: 1,
                fixLoop: createFixLoopState(goal, 1),
                afterSandbox: {
                  kind: "run_fixer",
                  goal,
                  round: 1,
                  ...(hasText(fixerHint) ? { hint: fixerHint } : {}),
                },
                pendingCapacityRequestId: undefined,
                pendingResumeHint: undefined,
                bundledReservation: undefined,
                waitingFor: undefined,
              },
              commands: [claimCmd, sandboxCmd],
            };
          }

          if (
            state.waitingFor === "mid_step" &&
            state.resumeState &&
            state.stoppedAt
          ) {
            return executeResumedCommand(
              state,
              state.resumeState,
              state.stoppedAt,
              event.reservationId,
              event.slotGrantId
            );
          }

          return null;
        },
        pr_merged: (state, event) => {
          if (state.waitingFor !== "mid_step") {
            return null;
          }
          if (!matchesActivePr(state, event, { allowPendingOpenPr: true })) {
            return needsReconcileForUnconfirmedPr(state)
              ? null
              : { next: state, commands: [] };
          }
          return transitionToMerged(state, event.prNumber, event.repo);
        },
        pr_closed: (state, event) => {
          if (state.waitingFor !== "mid_step") {
            return null;
          }
          if (!matchesActivePr(state, event, { allowPendingOpenPr: true })) {
            return needsReconcileForUnconfirmedPr(state)
              ? null
              : { next: state, commands: [] };
          }
          return transitionToAbandoned(
            state,
            "PR closed while waiting to resume.",
            event.prNumber,
            event.repo
          );
        },
        command_needs_you: handleNeedsYou,
        issue_ignored: handleAbandon,
        issue_resolved_without_merged_pr: handleAbandon,
      },

      triaging: {
        evidence_gathered: (state) => {
          if (!state.pendingTriager) {
            return { next: state, commands: [] };
          }
          const seq = nextSeq(state);
          const pending = state.pendingTriager;
          return {
            next: {
              ...state,
              commandSeq: seq,
              pendingTriager: undefined,
            },
            commands: [
              {
                kind: "run_triager",
                commandId: formatTicketCommandId(
                  state.ticketKey,
                  state.attempt,
                  "triager",
                  seq
                ),
                reservationId: pending.reservationId,
                ticketKey: state.ticketKey,
                attempt: state.attempt,
                deliveryId: state.triggerDeliveryId,
                previousFixContext: state.previousFixContext,
                hint: pending.hint,
              },
            ],
          };
        },
        triaged: (state, event) => {
          if (state.pendingTriager) {
            return { next: state, commands: [] };
          }
          const withRepo: TicketState = hasText(event.targetRepo)
            ? { ...state, targetRepo: event.targetRepo }
            : state;
          if (event.verdict === "fix" || event.verdict === "instrument") {
            const withVerdict: TicketState = {
              ...withRepo,
              triageVerdict: event.verdict,
            };
            return buildCapacityWaitTransition(withVerdict, {
              waitingFor: "slot_and_spend",
              requestKind: "slot_and_spend",
              needsSlot: true,
              estimatedMicros: addUsdMicros(estimates.sandbox, estimates.fixer),
            });
          }

          const seq = nextSeq(withRepo);
          if (event.verdict === "report") {
            return {
              next: {
                ...withRepo,
                kind: "reported",
                commandSeq: seq,
              },
              commands: [
                {
                  kind: "note_issue",
                  commandId: formatTicketCommandId(
                    withRepo.ticketKey,
                    withRepo.attempt,
                    "note_report",
                    seq
                  ),
                  ticketKey: withRepo.ticketKey,
                  body: event.findings ?? event.summary,
                },
              ],
            };
          }

          return {
            next: {
              ...withRepo,
              kind: "declined",
              commandSeq: seq,
            },
            commands: [
              {
                kind: "note_issue",
                commandId: formatTicketCommandId(
                  withRepo.ticketKey,
                  withRepo.attempt,
                  "note_decline",
                  seq
                ),
                ticketKey: withRepo.ticketKey,
                body: event.reason ?? event.summary,
              },
            ],
          };
        },
        budget_spent: (state, event) =>
          transitionToStuck(
            state,
            "Budget spent during triage",
            `Paused in triage after hitting budget: ${event.summary}`,
            {
              failedCommand: { kind: "run_triager" },
              overrideResumeState: event.resumeState,
              overrideStoppedAt: event.stoppedAt,
              overrideStoppedFixLoop: event.stoppedFixLoop,
            }
          ),
        command_needs_you: handleNeedsYou,
        issue_ignored: handleAbandon,
        issue_resolved_without_merged_pr: handleAbandon,
      },

      fixing: {
        sandbox_ready: (state) => {
          const goal = state.triageVerdict ?? "fix";
          const nextAction: ResumableCommandSpec = state.afterSandbox ?? {
            kind: "run_fixer",
            goal,
            round: Math.max(1, state.lastFixRound),
          };
          const withActiveSandbox: TicketState = {
            ...state,
            sandboxActive: true,
            afterSandbox: undefined,
          };

          if (nextAction.kind === "push_branch") {
            return {
              next: {
                ...withActiveSandbox,
                bundledReservation: undefined,
              },
              commands: [
                {
                  kind: "push_branch",
                  commandId: formatTicketCommandId(
                    state.ticketKey,
                    state.attempt,
                    "push",
                    nextAction.round
                  ),
                  ticketKey: state.ticketKey,
                  commitSha: nextAction.commitSha,
                  round: nextAction.round,
                  purpose: "round",
                },
              ],
            };
          }

          if (nextAction.kind === "run_reviewer") {
            if (state.bundledReservation) {
              return {
                next: {
                  ...withActiveSandbox,
                  lastFixRound: Math.max(state.lastFixRound, nextAction.round),
                },
                commands: [
                  {
                    kind: "run_reviewer",
                    commandId: formatTicketCommandId(
                      state.ticketKey,
                      state.attempt,
                      "reviewer",
                      nextAction.round
                    ),
                    reservationId: state.bundledReservation.reservationId,
                    ticketKey: state.ticketKey,
                    attempt: state.attempt,
                    deliveryId: state.triggerDeliveryId,
                    commitSha: nextAction.commitSha,
                    round: nextAction.round,
                    hint: nextAction.hint,
                  },
                ],
              };
            }
            return buildCapacityWaitTransition(withActiveSandbox, {
              waitingFor: "mid_step",
              requestKind: "spend",
              needsSlot: false,
              estimatedMicros: estimates.reviewer,
              resumeState: "fixing",
              stoppedAt: nextAction,
              stoppedFixLoop: state.fixLoop,
              needsSlotOnGrant: false,
            });
          }

          const nextStep = (): ResumableCommandSpec => {
            if (nextAction.kind === "run_fixer") {
              return nextAction;
            }
            if (nextAction.kind === "claim_and_fix") {
              return {
                kind: "run_fixer",
                goal: nextAction.goal,
                round: nextAction.round,
                hint: nextAction.hint,
              };
            }
            return {
              kind: "run_fixer",
              goal,
              round: Math.max(1, state.lastFixRound),
            };
          };
          const fixerSpec: ResumableCommandSpec = nextStep();

          if (state.bundledReservation && fixerSpec.kind === "run_fixer") {
            return {
              next: {
                ...withActiveSandbox,
                lastFixRound: Math.max(state.lastFixRound, fixerSpec.round),
              },
              commands: [
                {
                  kind: "run_fixer",
                  commandId: formatTicketCommandId(
                    state.ticketKey,
                    state.attempt,
                    "fixer",
                    fixerSpec.round
                  ),
                  reservationId: state.bundledReservation.reservationId,
                  ticketKey: state.ticketKey,
                  attempt: state.attempt,
                  deliveryId: state.triggerDeliveryId,
                  goal: fixerSpec.goal,
                  round: fixerSpec.round,
                  review: fixerSpec.review,
                  ciOrPrFeedback: fixerSpec.ciOrPrFeedback,
                  hint: fixerSpec.hint,
                },
              ],
            };
          }

          return buildCapacityWaitTransition(withActiveSandbox, {
            waitingFor: "mid_step",
            requestKind: "spend",
            needsSlot: false,
            estimatedMicros: estimates.fixer,
            resumeState: "fixing",
            stoppedAt: fixerSpec,
            stoppedFixLoop: state.fixLoop,
            needsSlotOnGrant: false,
          });
        },

        change_submitted: (state, event) => {
          const currentLoop =
            state.fixLoop ??
            createFixLoopState(
              state.triageVerdict ?? "fix",
              Math.max(1, state.lastFixRound)
            );
          const loopResult = fixLoopMachine.transition(currentLoop, {
            kind: "change_submitted",
            commitSha: event.commitSha,
          });
          if (loopResult.next.kind !== "pushing") {
            return null;
          }
          const [pushCmd] = loopResult.commands;
          if (!pushCmd || pushCmd.kind !== "push_branch") {
            return null;
          }
          return {
            next: {
              ...state,
              lastCommitSha: event.commitSha,
              fixLoop: loopResult.next,
            },
            commands: [
              {
                kind: "push_branch",
                commandId: formatTicketCommandId(
                  state.ticketKey,
                  state.attempt,
                  "push",
                  pushCmd.round
                ),
                ticketKey: state.ticketKey,
                commitSha: pushCmd.commitSha,
                round: pushCmd.round,
                purpose: "round",
              },
            ],
          };
        },

        pushed: (state) => {
          const currentLoop = state.fixLoop;
          if (!currentLoop) {
            return null;
          }
          if (state.afterPush) {
            const nextAction = state.afterPush.next;
            const savedFixLoop = state.afterPush.fixLoop;
            const withBranch: TicketState = {
              ...state,
              hasBranch: true,
              branchMayExist: false,
              afterPush: undefined,
            };
            if (nextAction.kind === "run_reviewer") {
              const reviewLoop: FixLoopState = savedFixLoop ?? {
                kind: "reviewing",
                round: nextAction.round,
                goal: state.triageVerdict ?? "fix",
                commitSha: nextAction.commitSha,
              };
              return buildCapacityWaitTransition(
                { ...withBranch, fixLoop: reviewLoop },
                {
                  waitingFor: "mid_step",
                  requestKind: "spend",
                  needsSlot: false,
                  estimatedMicros: estimates.reviewer,
                  resumeState: "fixing",
                  stoppedAt: nextAction,
                  stoppedFixLoop: reviewLoop,
                  needsSlotOnGrant: false,
                }
              );
            }
            if (
              nextAction.kind === "run_fixer" ||
              nextAction.kind === "claim_and_fix"
            ) {
              const fixerSpec: Extract<
                ResumableCommandSpec,
                { readonly kind: "run_fixer" }
              > =
                nextAction.kind === "claim_and_fix"
                  ? {
                      kind: "run_fixer",
                      goal: nextAction.goal,
                      round: nextAction.round,
                      hint: nextAction.hint,
                    }
                  : nextAction;
              const writeLoop: FixLoopState =
                savedFixLoop ??
                createFixLoopState(
                  fixerSpec.goal,
                  fixerSpec.round,
                  fixerSpec.review ?? fixerSpec.ciOrPrFeedback
                );
              return buildCapacityWaitTransition(
                {
                  ...withBranch,
                  lastFixRound: Math.max(state.lastFixRound, fixerSpec.round),
                  fixLoop: writeLoop,
                },
                {
                  waitingFor: "mid_step",
                  requestKind: "spend",
                  needsSlot: false,
                  estimatedMicros: estimates.fixer,
                  resumeState: "fixing",
                  stoppedAt: fixerSpec,
                  stoppedFixLoop: writeLoop,
                  needsSlotOnGrant: false,
                }
              );
            }
          }
          const loopResult = fixLoopMachine.transition(currentLoop, {
            kind: "pushed",
          });
          if (loopResult.next.kind !== "reviewing") {
            return null;
          }
          const [reviewCmd] = loopResult.commands;
          if (!reviewCmd || reviewCmd.kind !== "run_reviewer") {
            return null;
          }
          const withBranch: TicketState = {
            ...state,
            hasBranch: true,
            branchMayExist: false,
            fixLoop: loopResult.next,
          };
          return buildCapacityWaitTransition(withBranch, {
            waitingFor: "mid_step",
            requestKind: "spend",
            needsSlot: false,
            estimatedMicros: estimates.reviewer,
            resumeState: "fixing",
            stoppedAt: {
              kind: "run_reviewer",
              commitSha: reviewCmd.commitSha,
              round: reviewCmd.round,
            },
            stoppedFixLoop: loopResult.next,
            needsSlotOnGrant: false,
          });
        },

        reviewer_passed: (state, event) => {
          const currentLoop = state.fixLoop;
          if (!currentLoop) {
            return null;
          }
          const loopResult = fixLoopMachine.transition(currentLoop, {
            kind: "reviewer_passed",
          });
          if (
            loopResult.next.kind !== "done" ||
            loopResult.next.outcome !== "fix_loop_passed"
          ) {
            return null;
          }
          const seq = nextSeq(state);
          const commands: TicketCommand[] = [
            {
              kind: "open_pr",
              commandId: formatTicketCommandId(
                state.ticketKey,
                state.attempt,
                "open_pr",
                seq
              ),
              ticketKey: state.ticketKey,
              prTitle: event.prTitle,
              prSummary: event.prSummary,
            },
          ];
          let finalSeq = seq;
          if (state.sandboxActive) {
            finalSeq = seq + 1;
            commands.push({
              kind: "stop_sandbox",
              commandId: formatTicketCommandId(
                state.ticketKey,
                state.attempt,
                "stop_sandbox",
                finalSeq
              ),
              ticketKey: state.ticketKey,
            });
          }
          return {
            next: {
              ...state,
              kind: "pr_open",
              commandSeq: finalSeq,
              sandboxActive: false,
              prOpenPending: !state.hasOpenPr,
              pendingStopSandboxAfterPush: false,
              bundledReservation: undefined,
              afterSandbox: undefined,
              prTitle: event.prTitle,
              prSummary: event.prSummary,
              fixLoop: undefined,
            },
            commands,
          };
        },

        reviewer_sent_back: (state, event) => {
          const currentLoop = state.fixLoop;
          if (!currentLoop) {
            return null;
          }
          const loopResult = fixLoopMachine.transition(currentLoop, {
            kind: "reviewer_sent_back",
            review: event.review,
          });
          if (loopResult.next.kind !== "writing") {
            return null;
          }
          const nextRound = loopResult.next.round;
          const updatedState: TicketState = {
            ...state,
            lastFixRound: nextRound,
            fixLoop: loopResult.next,
          };
          const stoppedAt = {
            kind: "run_fixer",
            goal: loopResult.next.goal,
            round: nextRound,
            review: event.review,
          } as const;
          if (event.pause === true) {
            return transitionToStuck(
              updatedState,
              "Reviewer requested changes",
              "The reviewer requested changes. Resume to start another fixer round.",
              {
                overrideStoppedAt: stoppedAt,
                overrideStoppedFixLoop: loopResult.next,
              }
            );
          }
          return buildCapacityWaitTransition(updatedState, {
            waitingFor: "mid_step",
            requestKind: "spend",
            needsSlot: false,
            estimatedMicros: estimates.fixer,
            resumeState: "fixing",
            stoppedAt,
            stoppedFixLoop: loopResult.next,
            needsSlotOnGrant: false,
          });
        },

        pr_merged: (state, event) => {
          if (matchesActivePr(state, event, { allowPendingOpenPr: true })) {
            return transitionToMerged(state, event.prNumber, event.repo);
          }
          return needsReconcileForUnconfirmedPr(state)
            ? null
            : { next: state, commands: [] };
        },
        pr_closed: (state, event) => {
          if (matchesActivePr(state, event, { allowPendingOpenPr: true })) {
            return transitionToAbandoned(
              state,
              "PR closed while fixing.",
              event.prNumber,
              event.repo
            );
          }
          return needsReconcileForUnconfirmedPr(state)
            ? null
            : { next: state, commands: [] };
        },
        budget_spent: (state, event) => {
          const currentLoop =
            state.fixLoop ??
            createFixLoopState(
              state.triageVerdict ?? "fix",
              Math.max(1, state.lastFixRound)
            );
          fixLoopMachine.transition(currentLoop, { kind: "budget_spent" });
          return transitionToStuck(
            state,
            "Budget spent during fix loop",
            `Paused during fix loop after hitting budget: ${event.summary}`,
            {
              pushBranchIfPresent: true,
              overrideResumeState: event.resumeState,
              overrideStoppedAt: event.stoppedAt,
              overrideStoppedFixLoop: event.stoppedFixLoop,
            }
          );
        },
        command_needs_you: handleNeedsYou,
        issue_ignored: handleAbandon,
        issue_resolved_without_merged_pr: handleAbandon,
      },

      pr_open: {
        ci_failed: (state, event) => {
          if (
            !matchesActiveRepo(state, event.repo) ||
            !matchesActiveCommit(state, event.headSha)
          ) {
            return { next: state, commands: [] };
          }
          const nextRound = state.lastFixRound + 1;
          const goal = state.triageVerdict ?? "fix";
          const nextLoop = createFixLoopState(
            goal,
            nextRound,
            event.logExcerpt
          );
          const fixerSpec: ResumableCommandSpec = {
            kind: "run_fixer",
            goal,
            round: nextRound,
            ciOrPrFeedback: event.logExcerpt,
          };
          const updatedState: TicketState = {
            ...state,
            targetRepo: state.targetRepo ?? event.repo,
            lastFixRound: nextRound,
          };
          if (state.budgetSpentMicros >= state.budgetLimitMicros) {
            return transitionToStuck(
              updatedState,
              "Ticket budget spent before CI fix",
              `Paused on CI failure after reaching ticket budget (${formatMicrosToUsd(state.budgetSpentMicros)})`,
              {
                overrideResumeState: "fixing",
                overrideStoppedAt: fixerSpec,
                overrideStoppedFixLoop: nextLoop,
              }
            );
          }
          if (!state.sandboxActive) {
            return buildCapacityWaitTransition(updatedState, {
              waitingFor: "mid_step",
              requestKind: "spend",
              needsSlot: false,
              estimatedMicros: addUsdMicros(estimates.sandbox, estimates.fixer),
              resumeState: "fixing",
              stoppedAt: { kind: "start_sandbox", next: fixerSpec },
              stoppedFixLoop: nextLoop,
              needsSlotOnGrant: false,
            });
          }
          return buildCapacityWaitTransition(updatedState, {
            waitingFor: "mid_step",
            requestKind: "spend",
            needsSlot: false,
            estimatedMicros: estimates.fixer,
            resumeState: "fixing",
            stoppedAt: fixerSpec,
            stoppedFixLoop: nextLoop,
            needsSlotOnGrant: false,
          });
        },

        changes_requested: (state, event) => {
          if (!matchesActivePr(state, event, { allowPendingOpenPr: true })) {
            return needsReconcileForUnconfirmedPr(state)
              ? null
              : { next: state, commands: [] };
          }
          const nextRound = state.lastFixRound + 1;
          const goal = state.triageVerdict ?? "fix";
          const nextLoop = createFixLoopState(goal, nextRound, event.comment);
          const fixerSpec: ResumableCommandSpec = {
            kind: "run_fixer",
            goal,
            round: nextRound,
            ciOrPrFeedback: event.comment,
          };
          const updatedState: TicketState = {
            ...state,
            hasOpenPr: true,
            prOpenPending: false,
            openPrDispatchedUnconfirmed: false,
            prNumber: state.prNumber ?? event.prNumber,
            targetRepo: state.targetRepo ?? event.repo,
            lastFixRound: nextRound,
          };
          if (state.budgetSpentMicros >= state.budgetLimitMicros) {
            return transitionToStuck(
              updatedState,
              "Ticket budget spent before PR feedback fix",
              `Paused on PR review feedback after reaching ticket budget (${formatMicrosToUsd(state.budgetSpentMicros)})`,
              {
                overrideResumeState: "fixing",
                overrideStoppedAt: fixerSpec,
                overrideStoppedFixLoop: nextLoop,
              }
            );
          }
          if (!state.sandboxActive) {
            return buildCapacityWaitTransition(updatedState, {
              waitingFor: "mid_step",
              requestKind: "spend",
              needsSlot: false,
              estimatedMicros: addUsdMicros(estimates.sandbox, estimates.fixer),
              resumeState: "fixing",
              stoppedAt: { kind: "start_sandbox", next: fixerSpec },
              stoppedFixLoop: nextLoop,
              needsSlotOnGrant: false,
            });
          }
          return buildCapacityWaitTransition(updatedState, {
            waitingFor: "mid_step",
            requestKind: "spend",
            needsSlot: false,
            estimatedMicros: estimates.fixer,
            resumeState: "fixing",
            stoppedAt: fixerSpec,
            stoppedFixLoop: nextLoop,
            needsSlotOnGrant: false,
          });
        },

        pr_merged: (state, event) => {
          if (matchesActivePr(state, event, { allowPendingOpenPr: true })) {
            return transitionToMerged(state, event.prNumber, event.repo);
          }
          return needsReconcileForUnconfirmedPr(state)
            ? null
            : { next: state, commands: [] };
        },
        pr_closed: (state, event) => {
          if (matchesActivePr(state, event, { allowPendingOpenPr: true })) {
            return transitionToAbandoned(
              state,
              "Draft PR closed before merge.",
              event.prNumber,
              event.repo
            );
          }
          return needsReconcileForUnconfirmedPr(state)
            ? null
            : { next: state, commands: [] };
        },
        command_needs_you: handleNeedsYou,
        issue_ignored: handleAbandon,
        issue_resolved_without_merged_pr: handleAbandon,
      },

      reported: {
        // A recovered monitor can regress without an intervening issue.resolved webhook.
        issue_regressed: (state, event) =>
          hasText(event.previousDetection)
            ? startNewAttemptTriage(state, estimates, undefined, event)
            : null,
        issue_resolved: (state) => ({
          next: { ...state, kind: "resolved" },
          commands: [],
        }),
        command_needs_you: handleNeedsYou,
        issue_ignored: handleAbandon,
      },

      declined: {
        assigned: (state) => startNewAttemptTriage(state, estimates),
        command_needs_you: handleNeedsYou,
        issue_ignored: handleAbandon,
        issue_resolved_without_merged_pr: handleAbandon,
      },

      merged: {
        issue_resolved: (state) => ({
          next: { ...state, kind: "resolved" },
          commands: [],
        }),
        issue_regressed: handleRegression,
        alert_fired: handleRegression,
        command_needs_you: handleNeedsYou,
      },

      resolved: {
        issue_regressed: handleRegression,
        alert_fired: handleRegression,
        assigned: (state) =>
          startNewAttemptTriage(state, estimates, state.previousFixContext),
        command_needs_you: handleNeedsYou,
      },

      abandoned: {
        assigned: (state) => startNewAttemptTriage(state, estimates),
        command_needs_you: handleNeedsYou,
      },

      stuck: {
        pr_merged: (state, event) => {
          if (matchesActivePr(state, event, { allowPendingOpenPr: true })) {
            return transitionToMerged(state, event.prNumber, event.repo);
          }
          return needsReconcileForUnconfirmedPr(state)
            ? null
            : { next: state, commands: [] };
        },
        pr_closed: (state, event) => {
          if (matchesActivePr(state, event, { allowPendingOpenPr: true })) {
            return transitionToAbandoned(
              state,
              "Draft PR closed while stuck.",
              event.prNumber,
              event.repo
            );
          }
          return needsReconcileForUnconfirmedPr(state)
            ? null
            : { next: state, commands: [] };
        },
        command_needs_you: (state, event) => {
          const seq = nextSeq(state);
          const nextDeferred = appendDeferredSpec(
            state.deferredResumeCommands,
            event.failedCommand,
            state.stoppedAt
          );
          return {
            next: {
              ...state,
              commandSeq: seq,
              stuckReason: event.reason,
              ...(nextDeferred ? { deferredResumeCommands: nextDeferred } : {}),
            },
            commands: [
              {
                kind: "report_factory_error",
                commandId: formatTicketCommandId(
                  state.ticketKey,
                  state.attempt,
                  "factory_error",
                  seq
                ),
                ticketKey: state.ticketKey,
                reason: event.reason,
              },
            ],
          };
        },
        assigned: (state, event) =>
          resumeFromStuck(state, event.comment, estimates),
        issue_commented: (state, event) =>
          resumeFromStuck(state, event.comment, estimates),
        issue_ignored: handleAbandon,
        issue_resolved_without_merged_pr: handleAbandon,
      },
    },

    unmatched: (state): MachineTransition<TicketState, TicketCommand> => {
      const seq = nextSeq(state);
      return {
        next: {
          ...state,
          commandSeq: seq,
        },
        commands: [
          {
            kind: "reconcile",
            commandId: formatTicketCommandId(
              state.ticketKey,
              state.attempt,
              "reconcile",
              seq
            ),
            ticketKey: state.ticketKey,
          },
        ],
      };
    },
  });
};

const resumeFromStuck = (
  state: TicketState,
  hint: string | undefined,
  estimates: AgentCostEstimates
): MachineTransition<TicketState, TicketCommand> => {
  const resumeState = state.resumeState ?? "triaging";
  const rawStoppedAt = buildStoppedAtFromState(state);
  const initialStoppedAt =
    resumeState === "fixing" &&
    state.pendingStopSandboxAfterPush &&
    state.sandboxActive &&
    rawStoppedAt.kind !== "push_branch"
      ? ({
          kind: "push_branch",
          commitSha: state.lastCommitSha ?? "",
          round: Math.max(1, state.lastFixRound),
          afterPush: rawStoppedAt,
          afterPushFixLoop: state.stoppedFixLoop,
        } satisfies ResumableCommandSpec)
      : rawStoppedAt;
  const stoppedAt = withHint(initialStoppedAt, hint);
  // Human reassignment or comment authorizes a fresh attempt budget (PRD section 6.1).
  const renewedState: TicketState = {
    ...state,
    budgetSpentMicros: ZERO_USD_MICROS,
    pendingStopSandboxAfterPush: false,
    pendingResumeHint:
      resumeState === "waiting_triage" ||
      resumeState === "waiting_slot_and_spend" ||
      resumeState === "triaging"
        ? hint
        : undefined,
  };

  if (resumeState === "waiting_triage") {
    return buildCapacityWaitTransition(renewedState, {
      waitingFor: "triage",
      requestKind: "triage",
      needsSlot: false,
      estimatedMicros: estimates.triager,
    });
  }

  if (resumeState === "waiting_slot_and_spend") {
    return buildCapacityWaitTransition(renewedState, {
      waitingFor: "slot_and_spend",
      requestKind: "slot_and_spend",
      needsSlot: true,
      estimatedMicros: addUsdMicros(estimates.sandbox, estimates.fixer),
    });
  }

  if (resumeState === "triaging") {
    return buildCapacityWaitTransition(renewedState, {
      waitingFor: "mid_step",
      requestKind: "spend",
      needsSlot: false,
      estimatedMicros: estimates.triager,
      resumeState: "triaging",
      stoppedAt,
      needsSlotOnGrant: false,
    });
  }

  const resumeFix = (): MachineTransition<TicketState, TicketCommand> => {
    let resumedStoppedAt = stoppedAt;
    let resumedFixLoop =
      state.pendingStopSandboxAfterPush &&
      state.sandboxActive &&
      rawStoppedAt.kind !== "push_branch"
        ? ({
            kind: "pushing",
            round: Math.max(1, state.lastFixRound),
            goal: state.triageVerdict ?? "fix",
            commitSha: state.lastCommitSha ?? "",
          } satisfies FixLoopState)
        : state.stoppedFixLoop;
    let nextLastFixRound = state.lastFixRound;
    const advanceRound = (): void => {
      if (
        stoppedAt.kind === "run_fixer" ||
        stoppedAt.kind === "claim_and_fix" ||
        stoppedAt.kind === "run_reviewer" ||
        stoppedAt.kind === "push_branch"
      ) {
        const nextRound = Math.max(state.lastFixRound, stoppedAt.round) + 1;
        const advancePushRound = (
          push: Extract<ResumableCommandSpec, { kind: "push_branch" }>
        ): void => {
          let alignedAfterPush = push.afterPush;
          let alignedAfterPushFixLoop = push.afterPushFixLoop;
          let alignedNextFixRound = nextRound;
          if (
            alignedAfterPush &&
            (alignedAfterPush.kind === "run_fixer" ||
              alignedAfterPush.kind === "claim_and_fix" ||
              alignedAfterPush.kind === "run_reviewer")
          ) {
            const alignedRound =
              alignedAfterPush.kind === "run_reviewer"
                ? Math.max(alignedAfterPush.round, nextRound)
                : Math.max(alignedAfterPush.round, nextRound + 1);
            alignedAfterPush = { ...alignedAfterPush, round: alignedRound };
            if (
              alignedAfterPushFixLoop &&
              alignedAfterPushFixLoop.kind !== "done"
            ) {
              alignedAfterPushFixLoop = {
                ...alignedAfterPushFixLoop,
                round: alignedRound,
              };
            }
            alignedNextFixRound = Math.max(nextRound, alignedRound);
          }
          resumedStoppedAt = {
            ...push,
            round: nextRound,
            ...(alignedAfterPush ? { afterPush: alignedAfterPush } : {}),
            ...(alignedAfterPushFixLoop
              ? { afterPushFixLoop: alignedAfterPushFixLoop }
              : {}),
          };
          resumedFixLoop = resumedFixLoop
            ? { ...resumedFixLoop, round: nextRound }
            : undefined;
          nextLastFixRound = alignedNextFixRound;
        };

        if (stoppedAt.kind === "push_branch") {
          advancePushRound(stoppedAt);
        } else {
          resumedStoppedAt = { ...stoppedAt, round: nextRound };
          resumedFixLoop = resumedFixLoop
            ? { ...resumedFixLoop, round: nextRound }
            : undefined;
          nextLastFixRound = nextRound;
        }
      }
    };

    advanceRound();

    let extraStopSeq = renewedState.commandSeq;
    const allocExtraStopSeq = () => {
      extraStopSeq += 1;
      return extraStopSeq;
    };
    const extraStopCommands: TicketCommand[] = [];
    const remainingDeferredAfterStops: ResumableCommandSpec[] = [];
    const scheduleDeferredStops = (): void => {
      for (const deferred of renewedState.deferredResumeCommands ?? []) {
        if (
          deferred.kind === "claim_issue" &&
          resumedStoppedAt.kind === "claim_and_fix"
        ) {
          continue;
        }
        if (
          deferred.kind === "stop_sandbox" ||
          deferred.kind === "claim_issue" ||
          (deferred.kind === "open_pr" && !state.hasOpenPr)
        ) {
          const stopCmd = specToDirectCommand(
            renewedState,
            deferred,
            "note_stuck",
            allocExtraStopSeq
          );
          if (stopCmd) {
            extraStopCommands.push(stopCmd);
          }
        } else {
          remainingDeferredAfterStops.push(deferred);
        }
      }
    };

    scheduleDeferredStops();

    const baseForResume: TicketState = {
      ...renewedState,
      commandSeq: extraStopSeq,
      lastFixRound: nextLastFixRound,
      deferredResumeCommands:
        remainingDeferredAfterStops.length > 0
          ? remainingDeferredAfterStops
          : undefined,
    };
    const needsSlot = !state.hasSlot && !state.hasOpenPr;

    if (!state.sandboxActive) {
      const resumedWork = () => {
        if (resumedStoppedAt.kind === "push_branch") {
          return estimates.sandbox;
        }
        if (resumedStoppedAt.kind === "run_reviewer") {
          return addUsdMicros(estimates.sandbox, estimates.reviewer);
        }
        return addUsdMicros(estimates.sandbox, estimates.fixer);
      };
      const bundledEstimate = resumedWork();
      return buildCapacityWaitTransition(baseForResume, {
        waitingFor: "mid_step",
        requestKind: needsSlot ? "slot_and_spend" : "spend",
        needsSlot,
        estimatedMicros: bundledEstimate,
        resumeState: "fixing",
        stoppedAt: { kind: "start_sandbox", next: resumedStoppedAt },
        stoppedFixLoop: resumedFixLoop,
        needsSlotOnGrant: needsSlot,
        extraCommands: extraStopCommands,
      });
    }

    const isPaid =
      resumedStoppedAt.kind === "run_fixer" ||
      resumedStoppedAt.kind === "claim_and_fix" ||
      resumedStoppedAt.kind === "run_reviewer";
    const resumedAction = () => {
      if (resumedStoppedAt.kind === "run_reviewer") {
        return estimates.reviewer;
      }
      if (isPaid) {
        return estimates.fixer;
      }
      return ZERO_USD_MICROS;
    };
    const estimatedMicros = resumedAction();

    if (!needsSlot && !isPaid) {
      const immediate = executeResumedCommand(
        { ...baseForResume, needsSlotOnGrant: false },
        "fixing",
        resumedStoppedAt,
        undefined,
        state.slotGrantId
      );
      return {
        next: immediate.next,
        commands: [...extraStopCommands, ...immediate.commands],
      };
    }

    const requestKind = () => {
      if (needsSlot && isPaid) {
        return "slot_and_spend";
      }
      if (needsSlot) {
        return "slot";
      }
      return "spend";
    };
    return buildCapacityWaitTransition(baseForResume, {
      waitingFor: "mid_step",
      requestKind: requestKind(),
      needsSlot,
      estimatedMicros,
      resumeState: "fixing",
      stoppedAt: resumedStoppedAt,
      stoppedFixLoop: resumedFixLoop,
      needsSlotOnGrant: needsSlot,
      extraCommands: extraStopCommands,
    });
  };

  if (resumeState === "fixing") {
    return resumeFix();
  }

  if (resumeState === "pr_open" && !state.hasSlot) {
    return buildCapacityWaitTransition(renewedState, {
      waitingFor: "mid_step",
      requestKind: "slot",
      needsSlot: true,
      estimatedMicros: ZERO_USD_MICROS,
      resumeState: "pr_open",
      stoppedAt,
      needsSlotOnGrant: true,
    });
  }

  return executeResumedCommand(
    { ...renewedState, needsSlotOnGrant: false },
    resumeState,
    stoppedAt,
    undefined,
    state.slotGrantId
  );
};

/** Default pure Ticket state machine instance using DEFAULT_AGENT_COST_ESTIMATES. */
export const ticketMachine = createTicketMachine(DEFAULT_AGENT_COST_ESTIMATES);

/** Creates a Ticket state machine parameterized by custom agent spend estimates. */
export const buildTicketMachineWithEstimates = createTicketMachine;

/** Derives ordered catch-up events from current Sentry issue and GitHub PR state during reconcile. */
const canReconcilePr = (state: TicketState, snapshot: ReconcileSnapshot) =>
  (state.kind === "fixing" ||
    state.kind === "pr_open" ||
    (state.kind === "waiting" && state.waitingFor === "mid_step") ||
    (state.kind === "stuck" &&
      (state.hasOpenPr || Boolean(state.prOpenPending)))) &&
  matchesActivePr(
    state,
    { prNumber: snapshot.prNumber, repo: snapshot.repo },
    { allowPendingOpenPr: true }
  );

export const planReconcileEvents = (
  state: TicketState,
  snapshot: ReconcileSnapshot
): readonly TicketEvent[] => {
  if (state.kind === "none") {
    return [];
  }

  if (snapshot.prStatus === "merged" && canReconcilePr(state, snapshot)) {
    if (snapshot.issueStatus === "resolved") {
      return [
        {
          kind: "pr_merged",
          prNumber: snapshot.prNumber,
          repo: snapshot.repo,
        },
        { kind: "issue_resolved" },
      ];
    }
    return [
      { kind: "pr_merged", prNumber: snapshot.prNumber, repo: snapshot.repo },
    ];
  }

  if (snapshot.prStatus === "closed" && canReconcilePr(state, snapshot)) {
    return [
      { kind: "pr_closed", prNumber: snapshot.prNumber, repo: snapshot.repo },
    ];
  }

  if (
    snapshot.issueStatus === "ignored" &&
    state.kind !== "merged" &&
    state.kind !== "resolved" &&
    state.kind !== "abandoned"
  ) {
    return [{ kind: "issue_ignored" }];
  }

  if (snapshot.issueStatus === "resolved") {
    if (state.kind === "merged" || state.kind === "reported") {
      return [{ kind: "issue_resolved" }];
    }
    if (
      snapshot.prStatus !== "merged" &&
      state.kind !== "resolved" &&
      state.kind !== "abandoned"
    ) {
      return [{ kind: "issue_resolved_without_merged_pr" }];
    }
  }

  return [];
};

/** Persistent pending command record stored inside the Ticket Durable Object transaction. */
export interface PendingTicketCommand {
  readonly command: TicketCommand;
  readonly attempt: number;
  readonly dispatched: boolean;
  readonly everDispatched: boolean;
  readonly retries: number;
}

/** Complete JSON-serializable state stored for one Ticket Durable Object (PRD section 9.2). */
export interface TicketRecord {
  readonly state: TicketState;
  readonly seenDeliveryIds: Readonly<Record<string, true>>;
  readonly pendingCommands: readonly PendingTicketCommand[];
  readonly totalSpendMicros: UsdMicros;
}

/** Outcome returned when an external event or command result is processed by the pure controller. */
export interface TicketControllerStepResult {
  readonly record: TicketRecord;
  readonly applied: boolean;
  readonly duplicateDelivery: boolean;
  readonly droppedReason?: string;
  readonly rearmAlarm: boolean;
  readonly transition?: {
    readonly from: TicketStateKind;
    readonly to: TicketStateKind;
    /** The controller can stop a successful command before the next paid step. */
    readonly stopReason?: "budget_spent";
  };
  readonly retiredCommands: readonly TicketCommand[];
  readonly emittedCommands: readonly TicketCommand[];
}

/** Result delivered back to the Ticket controller when a pending command finishes or fails. */
export type CommandExecutionResult =
  | {
      readonly kind: "event";
      readonly event: TicketEvent;
      readonly costMicros?: UsdMicros;
    }
  | {
      readonly kind: "ack";
      readonly prOpened?: boolean;
      readonly branchPushed?: boolean;
      readonly prNumber?: number;
      readonly repo?: string;
      readonly costMicros?: UsdMicros;
    }
  | {
      readonly kind: "collect_result";
      readonly finished: boolean;
      readonly costMicros: UsdMicros;
    }
  | {
      readonly kind: "reconcile_snapshot";
      readonly snapshot: ReconcileSnapshot;
    }
  | {
      readonly kind: "retryable_error";
      readonly reason: string;
      readonly costMicros?: UsdMicros;
    }
  | {
      readonly kind: "needs_you_error";
      readonly reason: string;
      readonly costMicros?: UsdMicros;
    };

/** Maximum retry attempts before a retryable command failure escalates to stuck (PRD section 6.7). */
export const MAX_COMMAND_RETRIES = 5;

/** Creates an empty persisted TicketRecord for a newly addressed ticket key. */
export const createTicketRecord = (
  ticketKey: TicketKey,
  options?: { readonly budgetLimitMicros?: UsdMicros }
): TicketRecord => ({
  state: createInitialTicketState(ticketKey, options),
  seenDeliveryIds: {},
  pendingCommands: [],
  totalSpendMicros: ZERO_USD_MICROS,
});

const resumeGoal = (state: TicketState) => state.triageVerdict ?? "fix";
const commandToResumableSpec = (
  command: TicketCommand,
  state: TicketState
): ResumableCommandSpec | undefined => {
  if (isCapacityOperation(command)) {
    return undefined;
  }
  switch (command.kind) {
    case "gather_evidence": {
      return { kind: "triage_gather_and_run" };
    }
    case "run_triager": {
      return { kind: "run_triager", hint: command.hint };
    }
    case "claim_issue": {
      return {
        kind: "claim_and_fix",
        goal: resumeGoal(state),
        round: Math.max(1, state.lastFixRound),
      };
    }
    case "start_sandbox": {
      return state.afterSandbox ?? buildStoppedAtFromState(state);
    }
    case "stop_sandbox": {
      return { kind: "stop_sandbox", commandId: command.commandId };
    }
    case "run_fixer": {
      return {
        kind: "run_fixer",
        goal: command.goal,
        round: command.round,
        review: command.review,
        ciOrPrFeedback: command.ciOrPrFeedback,
        hint: command.hint,
      };
    }
    case "run_reviewer": {
      return {
        kind: "run_reviewer",
        commitSha: command.commitSha,
        round: command.round,
        hint: command.hint,
      };
    }
    case "push_branch": {
      return {
        kind: "push_branch",
        commitSha: command.commitSha ?? "",
        round: command.round,
        ...(state.afterPush
          ? {
              afterPush: state.afterPush.next,
              afterPushFixLoop: state.afterPush.fixLoop,
            }
          : {}),
      };
    }
    case "open_pr": {
      return {
        kind: "open_pr",
        prTitle: command.prTitle,
        prSummary: command.prSummary,
        commandId: command.commandId,
      };
    }
    case "note_issue": {
      return {
        kind: "note_issue",
        body: command.body,
        commandId: command.commandId,
      };
    }
    case "close_pr": {
      return { kind: "close_pr", commandId: command.commandId };
    }
    case "delete_branch": {
      return { kind: "delete_branch", commandId: command.commandId };
    }

    case "reconcile":
    case "report_factory_error":
    case "stop_agent": {
      return undefined;
    }
    default: {
      throw new Error("Unexpected command or state");
    }
  }
};

const isPhaseCommandRetiredOnStateChange = (
  kind: TicketCommand["kind"]
): boolean =>
  kind === "request_capacity" ||
  kind === "gather_evidence" ||
  kind === "run_triager" ||
  kind === "start_sandbox" ||
  kind === "run_fixer" ||
  kind === "run_reviewer" ||
  kind === "push_branch" ||
  kind === "reconcile";

const applyTransitionAndRetirements = (
  record: TicketRecord,
  event: TicketEvent,
  extraPrecedingCommands: readonly TicketCommand[] = [],
  costDeltaMicros: UsdMicros = ZERO_USD_MICROS,
  triggerDeliveryId?: DeliveryId
): {
  readonly nextRecord: TicketRecord;
  readonly retiredCommands: readonly TicketCommand[];
  readonly emittedCommands: readonly TicketCommand[];
  readonly from: TicketStateKind;
  readonly to: TicketStateKind;
} => {
  const prevState = record.state;
  const candidateState: TicketState =
    triggerDeliveryId && event.kind !== "capacity_granted"
      ? { ...prevState, triggerDeliveryId }
      : prevState;
  const { next: rawNext, commands } = ticketMachine.transition(
    candidateState,
    event
  );
  const isUnmatchedReconcile =
    commands.length === 1 &&
    commands[0]?.kind === "reconcile" &&
    rawNext.kind === prevState.kind;
  const next = isUnmatchedReconcile
    ? { ...rawNext, triggerDeliveryId: prevState.triggerDeliveryId }
    : rawNext;

  const attemptChanged = next.attempt !== prevState.attempt;
  const hasPendingCleanup = record.pendingCommands.some((item) =>
    isCleanupCommandKind(item.command.kind)
  );
  if (attemptChanged && hasPendingCleanup) {
    // Wait for stop_sandbox, close_pr, and delete_branch from the previous attempt before starting a new attempt.
    return {
      nextRecord: {
        ...record,
        state: {
          ...prevState,
          queuedAfterCleanup: {
            waitFor: "all_cleanup",
            event,
            triggerDeliveryId: triggerDeliveryId ?? prevState.triggerDeliveryId,
          },
        },
      },
      retiredCommands: [],
      emittedCommands: [],
      from: prevState.kind,
      to: prevState.kind,
    };
  }

  const startsSandboxWhileStopping =
    commands.some((cmd) => cmd.kind === "start_sandbox") &&
    record.pendingCommands.some((item) => item.command.kind === "stop_sandbox");
  if (startsSandboxWhileStopping) {
    // Wait for prior stop_sandbox acknowledgement before launching another sandbox for the same ticket.
    const remainingForHold =
      event.kind === "capacity_granted"
        ? record.pendingCommands.filter(
            (item) =>
              !(
                item.command.kind === "request_capacity" &&
                item.command.request.requestId === event.requestId
              )
          )
        : record.pendingCommands;
    return {
      nextRecord: {
        ...record,
        state: {
          ...prevState,
          pendingCapacityRequestId: prevState.pendingCapacityRequestId,
          queuedAfterCleanup: {
            waitFor: "stop_sandbox",
            event,
            triggerDeliveryId: triggerDeliveryId ?? prevState.triggerDeliveryId,
          },
        },
        pendingCommands: remainingForHold,
      },
      retiredCommands: [],
      emittedCommands: [],
      from: prevState.kind,
      to: prevState.kind,
    };
  }

  const changedPhase = next.kind !== prevState.kind;
  const enteredHardTerminalOrStuck =
    changedPhase &&
    (next.kind === "abandoned" ||
      next.kind === "merged" ||
      next.kind === "stuck");
  let nextCommandSeq = next.commandSeq;
  let retiredDispatchedPush = false;
  let retiredDispatchedOpenPrAbandoned = false;
  let retiredDispatchedOpenPrStuck = false;

  const keptPending: PendingTicketCommand[] = [];
  const retiredCommands: TicketCommand[] = [];
  const retirementFollowUps: TicketCommand[] = [];
  const postTransitionFollowUps: TicketCommand[] = [];
  let capturedDeferred: readonly ResumableCommandSpec[] | undefined =
    next.kind === "stuck" ? next.deferredResumeCommands : undefined;

  const releaseQueuedGrant = (): void => {
    if (
      prevState.queuedAfterCleanup?.event.kind === "capacity_granted" &&
      next.queuedAfterCleanup === undefined
    ) {
      const queuedGrant = prevState.queuedAfterCleanup.event;
      if (queuedGrant.reservationId) {
        retirementFollowUps.push({
          kind: "release_capacity",
          commandId: formatMoneyCommandId(queuedGrant.reservationId, "release"),
          reservationId: queuedGrant.reservationId,
        });
      }
      if (
        queuedGrant.slotGrantId &&
        queuedGrant.slotGrantId !== prevState.slotGrantId
      ) {
        retirementFollowUps.push({
          kind: "release_slot",
          commandId: formatMoneyCommandId(
            queuedGrant.slotGrantId,
            "release_slot"
          ),
          slotGrantId: queuedGrant.slotGrantId,
        });
      }
    }
  };

  releaseQueuedGrant();

  const retireDirectCommand = (entry: PendingTicketCommand): void => {
    if (entry.command.kind === "open_pr") {
      if (
        entry.everDispatched &&
        !prevState.hasOpenPr &&
        prevState.prNumber === undefined
      ) {
        if (next.kind === "abandoned") {
          retiredDispatchedOpenPrAbandoned = true;
        } else if (next.kind === "stuck") {
          retiredDispatchedOpenPrStuck = true;
        }
      }
      if (next.kind === "stuck" && changedPhase && !prevState.hasOpenPr) {
        capturedDeferred = appendDeferredSpec(
          capturedDeferred,
          commandToResumableSpec(entry.command, prevState),
          next.stoppedAt
        );
      }
    } else if (
      next.kind === "stuck" &&
      changedPhase &&
      entry.command.kind === "claim_issue"
    ) {
      capturedDeferred = appendDeferredSpec(
        capturedDeferred,
        { kind: "claim_issue", commandId: entry.command.commandId },
        next.stoppedAt
      );
    } else if (
      next.kind === "stuck" &&
      changedPhase &&
      (entry.command.kind === "close_pr" ||
        entry.command.kind === "delete_branch" ||
        (entry.command.kind === "note_issue" &&
          !entry.command.commandId.includes(":note_stuck:")))
    ) {
      capturedDeferred = appendDeferredSpec(
        capturedDeferred,
        commandToResumableSpec(entry.command, prevState),
        next.stoppedAt
      );
    }
  };

  const retire = (entry: PendingTicketCommand) => {
    retiredCommands.push(entry.command);
    if (entry.command.kind === "request_capacity") {
      retirementFollowUps.push({
        kind: "cancel_capacity_request",
        commandId: formatMoneyCommandId(
          entry.command.request.requestId,
          "cancel"
        ),
        requestId: entry.command.request.requestId,
      });
    } else if (isPaidCommand(entry.command)) {
      const priorAccrued =
        prevState.bundledReservation?.reservationId ===
        entry.command.reservationId
          ? prevState.bundledReservation.accruedCostMicros
          : ZERO_USD_MICROS;
      if (entry.everDispatched) {
        if (entry.command.kind === "start_sandbox") {
          nextCommandSeq += 1;
          retirementFollowUps.push({
            kind: "stop_sandbox",
            commandId: formatTicketCommandId(
              next.ticketKey,
              next.attempt,
              "stop_sandbox",
              nextCommandSeq
            ),
            ticketKey: next.ticketKey,
          });
        } else {
          retirementFollowUps.push({
            kind: "stop_agent",
            commandId: formatTicketCommandId(
              next.ticketKey,
              next.attempt,
              `stop_${entry.command.commandId}`,
              nextCommandSeq
            ),
            targetCommandId: entry.command.commandId,
          });
        }
        retirementFollowUps.push({
          kind: "collect_capacity",
          commandId: formatMoneyCommandId(entry.command.commandId, "collect"),
          targetCommandId: entry.command.commandId,
          reservationId: entry.command.reservationId,
          ...(priorAccrued > 0 ? { priorCostMicros: priorAccrued } : {}),
        });
      } else if (priorAccrued > 0) {
        retirementFollowUps.push({
          kind: "settle_capacity",
          commandId: formatMoneyCommandId(
            entry.command.reservationId,
            "settle"
          ),
          reservationId: entry.command.reservationId,
          actualMicros: priorAccrued,
        });
      } else {
        retirementFollowUps.push({
          kind: "release_capacity",
          commandId: formatMoneyCommandId(
            entry.command.reservationId,
            "release"
          ),
          reservationId: entry.command.reservationId,
        });
      }
    } else if (entry.command.kind === "push_branch" && entry.everDispatched) {
      if (next.kind === "abandoned") {
        // Push acceptance on the forge may beat us if our ack is still in flight; schedule idempotent branch cleanup.
        const alreadyHasDeleteBranch =
          commands.some((c) => c.kind === "delete_branch") ||
          keptPending.some((item) => item.command.kind === "delete_branch") ||
          postTransitionFollowUps.some((c) => c.kind === "delete_branch");
        if (!alreadyHasDeleteBranch) {
          nextCommandSeq += 1;
          postTransitionFollowUps.push({
            kind: "delete_branch",
            commandId: formatTicketCommandId(
              next.ticketKey,
              next.attempt,
              "delete_branch",
              nextCommandSeq
            ),
            ticketKey: next.ticketKey,
          });
        }
      } else {
        retiredDispatchedPush = true;
      }
    } else {
      retireDirectCommand(entry);
    }
  };

  const retirePending = (): void => {
    for (const entry of record.pendingCommands) {
      if (
        isMoneyCommandKind(entry.command.kind) ||
        entry.command.kind === "stop_agent"
      ) {
        keptPending.push(entry);
        continue;
      }

      // A matching grant notification fulfills its request_capacity command; do not retire or cancel it.
      if (
        event.kind === "capacity_granted" &&
        changedPhase &&
        entry.command.kind === "request_capacity" &&
        entry.command.request.requestId === event.requestId
      ) {
        continue;
      }

      // Keep pending stop_sandbox until acknowledged across merged/abandoned/stuck so containers never leak.
      if (
        entry.command.kind === "stop_sandbox" &&
        !attemptChanged &&
        next.kind !== "fixing"
      ) {
        keptPending.push(entry);
        continue;
      }

      const replacedByNewOpenPr =
        entry.command.kind === "open_pr" &&
        commands.some((cmd) => cmd.kind === "open_pr");
      const shouldRetire =
        attemptChanged ||
        enteredHardTerminalOrStuck ||
        replacedByNewOpenPr ||
        (changedPhase &&
          isPhaseCommandRetiredOnStateChange(entry.command.kind));

      if (!shouldRetire) {
        keptPending.push(entry);
        continue;
      }

      retire(entry);
    }
  };

  retirePending();

  const mergePending = () => {
    const allNewCommands = [
      ...extraPrecedingCommands,
      ...retirementFollowUps,
      ...commands,
      ...postTransitionFollowUps,
    ];
    const mergedPending = [...keptPending];
    const existingCommandIds = new Set(
      mergedPending.map((item) => item.command.commandId)
    );
    const newlyAddedCommands: TicketCommand[] = [];

    for (const cmd of allNewCommands) {
      if (existingCommandIds.has(cmd.commandId)) {
        continue;
      }
      // Avoid stacking duplicate undispatched reconcile commands when out-of-order webhooks arrive back-to-back.
      if (
        cmd.kind === "reconcile" &&
        mergedPending.some(
          (item) => item.command.kind === "reconcile" && !item.dispatched
        )
      ) {
        continue;
      }
      existingCommandIds.add(cmd.commandId);
      mergedPending.push({
        command: cmd,
        attempt: next.attempt,
        dispatched: false,
        everDispatched: false,
        retries: 0,
      });
      newlyAddedCommands.push(cmd);
    }
    return { pending: mergedPending, added: newlyAddedCommands };
  };

  const { pending: mergedPending, added: newlyAddedCommands } = mergePending();

  const stateAfterRetirement = (): TicketState => {
    const baseFinalState =
      nextCommandSeq === next.commandSeq
        ? next
        : { ...next, commandSeq: nextCommandSeq };
    const withDeferredState =
      next.kind === "stuck" &&
      capturedDeferred !== baseFinalState.deferredResumeCommands
        ? { ...baseFinalState, deferredResumeCommands: capturedDeferred }
        : baseFinalState;
    const withBranchMayExist =
      retiredDispatchedPush &&
      !withDeferredState.hasBranch &&
      withDeferredState.kind !== "abandoned" &&
      withDeferredState.kind !== "merged"
        ? { ...withDeferredState, branchMayExist: true }
        : withDeferredState;
    const withUnconfirmedAbandoned =
      retiredDispatchedOpenPrAbandoned &&
      withBranchMayExist.kind === "abandoned"
        ? { ...withBranchMayExist, unconfirmedPriorPr: true }
        : withBranchMayExist;
    return retiredDispatchedOpenPrStuck &&
      withUnconfirmedAbandoned.kind === "stuck"
      ? { ...withUnconfirmedAbandoned, openPrDispatchedUnconfirmed: true }
      : withUnconfirmedAbandoned;
  };

  const finalState = stateAfterRetirement();

  return {
    nextRecord: {
      state: finalState,
      seenDeliveryIds: record.seenDeliveryIds,
      pendingCommands: mergedPending,
      totalSpendMicros: addUsdMicros(record.totalSpendMicros, costDeltaMicros),
    },
    retiredCommands,
    emittedCommands: newlyAddedCommands,
    from: prevState.kind,
    to: next.kind,
  };
};

/** Receives an external webhook event, enforcing delivery idempotency, atomic retirement, and alarm flagging. */
export const receiveTicketEvent = (
  record: TicketRecord,
  event: TicketEvent,
  deliveryId?: DeliveryId
): TicketControllerStepResult => {
  if (deliveryId && record.seenDeliveryIds[deliveryId]) {
    return {
      record,
      applied: false,
      duplicateDelivery: true,
      rearmAlarm: record.pendingCommands.length > 0,
      retiredCommands: [],
      emittedCommands: [],
    };
  }

  const nextSeen = deliveryId
    ? { ...record.seenDeliveryIds, [deliveryId]: true as const }
    : record.seenDeliveryIds;

  const outcome = applyTransitionAndRetirements(
    { ...record, seenDeliveryIds: nextSeen },
    event,
    [],
    ZERO_USD_MICROS,
    deliveryId
  );

  return {
    record: outcome.nextRecord,
    applied: true,
    duplicateDelivery: false,
    rearmAlarm: outcome.nextRecord.pendingCommands.length > 0,
    transition: { from: outcome.from, to: outcome.to },
    retiredCommands: outcome.retiredCommands,
    emittedCommands: outcome.emittedCommands,
  };
};

/** Marks the specified pending command ids as dispatched after sending them to adapters/Capacity. */
export const markCommandsDispatched = (
  record: TicketRecord,
  commandIds: readonly CommandId[]
): TicketRecord => {
  const idSet = new Set<string>(commandIds);
  return {
    ...record,
    pendingCommands: record.pendingCommands.map((entry) =>
      idSet.has(entry.command.commandId)
        ? { ...entry, dispatched: true, everDispatched: true }
        : entry
    ),
  };
};

/** Processes one command completion or failure result according to PRD sections 6.6, 6.7, and 9.2. */
export const applyCommandResult = (
  record: TicketRecord,
  commandId: CommandId,
  attempt: number,
  result: CommandExecutionResult
): TicketControllerStepResult => {
  const pendingIndex = record.pendingCommands.findIndex(
    (entry) => entry.command.commandId === commandId
  );
  if (pendingIndex === -1) {
    return {
      record,
      applied: false,
      duplicateDelivery: false,
      droppedReason: "command_not_pending",
      rearmAlarm: record.pendingCommands.length > 0,
      retiredCommands: [],
      emittedCommands: [],
    };
  }

  const entry = record.pendingCommands[pendingIndex];
  if (!entry) {
    return {
      record,
      applied: false,
      duplicateDelivery: false,
      droppedReason: "command_not_pending",
      rearmAlarm: record.pendingCommands.length > 0,
      retiredCommands: [],
      emittedCommands: [],
    };
  }

  // Money commands finish regardless of attempt changes and stay pending until acknowledged (PRD sections 6.6 and 9.2).
  const applyMoneyResult = (): TicketControllerStepResult => {
    const collectCapacity = (
      collect: Extract<TicketCommand, { kind: "collect_capacity" }>
    ): TicketControllerStepResult => {
      if (result.kind !== "collect_result" || !result.finished) {
        const nextPending =
          result.kind === "retryable_error" || result.kind === "needs_you_error"
            ? record.pendingCommands.map((item, idx) =>
                idx === pendingIndex
                  ? { ...item, retries: item.retries + 1, dispatched: false }
                  : item
              )
            : record.pendingCommands;
        return {
          record: { ...record, pendingCommands: nextPending },
          applied: result.kind !== "collect_result",
          duplicateDelivery: false,
          rearmAlarm: true,
          retiredCommands: [],
          emittedCommands: [],
        };
      }
      const remaining = record.pendingCommands.filter(
        (_, idx) => idx !== pendingIndex
      );
      const priorCost = collect.priorCostMicros ?? ZERO_USD_MICROS;
      const settleCmd: TicketCommand = {
        kind: "settle_capacity",
        commandId: formatMoneyCommandId(collect.reservationId, "settle"),
        reservationId: collect.reservationId,
        actualMicros: addUsdMicros(priorCost, result.costMicros),
      };
      const alreadyHasSettle = remaining.some(
        (item) => item.command.commandId === settleCmd.commandId
      );
      const nextPending = alreadyHasSettle
        ? remaining
        : [
            ...remaining,
            {
              command: settleCmd,
              attempt: record.state.attempt,
              dispatched: false,
              everDispatched: false,
              retries: 0,
            },
          ];
      return {
        record: {
          ...record,
          pendingCommands: nextPending,
          totalSpendMicros: addUsdMicros(
            record.totalSpendMicros,
            result.costMicros
          ),
        },
        applied: true,
        duplicateDelivery: false,
        rearmAlarm: nextPending.length > 0,
        retiredCommands: [],
        emittedCommands: alreadyHasSettle ? [] : [settleCmd],
      };
    };

    if (entry.command.kind === "collect_capacity") {
      return collectCapacity(entry.command);
    }

    if (result.kind !== "ack") {
      const nextPending = record.pendingCommands.map((item, idx) =>
        idx === pendingIndex
          ? {
              ...item,
              retries:
                result.kind === "retryable_error" ||
                result.kind === "needs_you_error"
                  ? item.retries + 1
                  : item.retries,
              dispatched: false,
            }
          : item
      );
      return {
        record: { ...record, pendingCommands: nextPending },
        applied: true,
        duplicateDelivery: false,
        rearmAlarm: true,
        retiredCommands: [],
        emittedCommands: [],
      };
    }

    const nextPending = record.pendingCommands.filter(
      (_, idx) => idx !== pendingIndex
    );
    return {
      record: {
        ...record,
        pendingCommands: nextPending,
      },
      applied: true,
      duplicateDelivery: false,
      rearmAlarm: nextPending.length > 0,
      retiredCommands: [],
      emittedCommands: [],
    };
  };

  if (isMoneyCommandKind(entry.command.kind)) {
    return applyMoneyResult();
  }

  // Targeted agent cancellation finishes regardless of attempt changes so an active run cannot outlive its stop signal.
  const applyStopResult = (): TicketControllerStepResult => {
    if (result.kind !== "ack") {
      const nextPending = record.pendingCommands.map((item, idx) =>
        idx === pendingIndex
          ? {
              ...item,
              retries:
                result.kind === "retryable_error" ||
                result.kind === "needs_you_error"
                  ? item.retries + 1
                  : item.retries,
              dispatched: false,
            }
          : item
      );
      return {
        record: { ...record, pendingCommands: nextPending },
        applied: true,
        duplicateDelivery: false,
        rearmAlarm: true,
        retiredCommands: [],
        emittedCommands: [],
      };
    }

    const nextPending = record.pendingCommands.filter(
      (_, idx) => idx !== pendingIndex
    );
    return {
      record: {
        ...record,
        pendingCommands: nextPending,
      },
      applied: true,
      duplicateDelivery: false,
      rearmAlarm: nextPending.length > 0,
      retiredCommands: [],
      emittedCommands: [],
    };
  };

  if (entry.command.kind === "stop_agent") {
    return applyStopResult();
  }

  if (attempt !== record.state.attempt) {
    return {
      record,
      applied: false,
      duplicateDelivery: false,
      droppedReason: "stale_attempt",
      rearmAlarm: record.pendingCommands.length > 0,
      retiredCommands: [],
      emittedCommands: [],
    };
  }

  if (result.kind === "retryable_error") {
    const nextRetries = entry.retries + 1;
    if (nextRetries < MAX_COMMAND_RETRIES) {
      const nextPending = record.pendingCommands.map((item, idx) =>
        idx === pendingIndex
          ? { ...item, retries: nextRetries, dispatched: false }
          : item
      );
      return {
        record: { ...record, pendingCommands: nextPending },
        applied: true,
        duplicateDelivery: false,
        rearmAlarm: true,
        retiredCommands: [],
        emittedCommands: [],
      };
    }
  }

  const remainingWithoutCmd = record.pendingCommands.filter(
    (_, idx) => idx !== pendingIndex
  );
  const costMicros =
    "costMicros" in result
      ? (result.costMicros ?? ZERO_USD_MICROS)
      : ZERO_USD_MICROS;
  const isPaid = isPaidCommand(entry.command);
  const calculateCharges = () => {
    const stopAndCollectOnExhaustedRetry =
      isPaid && result.kind === "retryable_error" && entry.everDispatched;
    const releaseUndispatchedOnExhaustedRetry =
      isPaid && result.kind === "retryable_error" && !entry.everDispatched;
    const unknownFinalCost =
      stopAndCollectOnExhaustedRetry || releaseUndispatchedOnExhaustedRetry;
    const effectiveCostDelta = unknownFinalCost ? ZERO_USD_MICROS : costMicros;
    const nextBudgetSpent =
      isPaid && !unknownFinalCost
        ? addUsdMicros(record.state.budgetSpentMicros, costMicros)
        : record.state.budgetSpentMicros;
    const priorBundledCost =
      isPaid &&
      record.state.bundledReservation?.reservationId ===
        entry.command.reservationId
        ? record.state.bundledReservation.accruedCostMicros
        : ZERO_USD_MICROS;
    const keepBundledForNext =
      entry.command.kind === "start_sandbox" &&
      entry.command.bundledWithNext === true &&
      result.kind === "event" &&
      result.event.kind === "sandbox_ready" &&
      nextBudgetSpent < record.state.budgetLimitMicros;

    const remainingReservation = () => {
      if (keepBundledForNext) {
        return {
          reservationId: entry.command.reservationId,
          accruedCostMicros: costMicros,
        };
      }
      return isPaid ? undefined : record.state.bundledReservation;
    };
    const nextBundledReservation = remainingReservation();
    return {
      nextBundledReservation,
      keepBundledForNext,
      priorBundledCost,
      nextBudgetSpent,
      stopAndCollectOnExhaustedRetry,
      releaseUndispatchedOnExhaustedRetry,
      unknownFinalCost,
      effectiveCostDelta,
    };
  };

  const {
    nextBundledReservation,
    keepBundledForNext,
    priorBundledCost,
    nextBudgetSpent,
    stopAndCollectOnExhaustedRetry,
    releaseUndispatchedOnExhaustedRetry,
    unknownFinalCost,
    effectiveCostDelta,
  } = calculateCharges();

  const recordCompletion = (): TicketRecord => {
    const pushMayHaveLanded =
      entry.command.kind === "push_branch" &&
      entry.everDispatched &&
      !record.state.hasBranch &&
      (result.kind === "retryable_error" || result.kind === "needs_you_error");
    const openPrMayHaveLanded =
      entry.command.kind === "open_pr" &&
      entry.everDispatched &&
      !record.state.hasOpenPr &&
      record.state.prNumber === undefined &&
      (result.kind === "retryable_error" || result.kind === "needs_you_error");

    const baseWithoutCmd: TicketRecord = {
      ...record,
      state: {
        ...record.state,
        branchMayExist: pushMayHaveLanded ? true : record.state.branchMayExist,
        openPrDispatchedUnconfirmed: openPrMayHaveLanded
          ? true
          : record.state.openPrDispatchedUnconfirmed,
        budgetSpentMicros: nextBudgetSpent,
        bundledReservation: nextBundledReservation,
      },
      pendingCommands: remainingWithoutCmd,
    };
    return baseWithoutCmd;
  };

  const baseWithoutCmd = recordCompletion();

  const settleReservation = (): TicketCommand[] => {
    const settleCommands: TicketCommand[] = [];
    if (isPaid && !keepBundledForNext && !unknownFinalCost) {
      settleCommands.push({
        kind: "settle_capacity",
        commandId: formatMoneyCommandId(entry.command.reservationId, "settle"),
        reservationId: entry.command.reservationId,
        actualMicros: addUsdMicros(priorBundledCost, costMicros),
      });
    } else if (releaseUndispatchedOnExhaustedRetry && isPaid) {
      if (priorBundledCost > 0) {
        settleCommands.push({
          kind: "settle_capacity",
          commandId: formatMoneyCommandId(
            entry.command.reservationId,
            "settle"
          ),
          reservationId: entry.command.reservationId,
          actualMicros: priorBundledCost,
        });
      } else {
        settleCommands.push({
          kind: "release_capacity",
          commandId: formatMoneyCommandId(
            entry.command.reservationId,
            "release"
          ),
          reservationId: entry.command.reservationId,
        });
      }
    }
    return settleCommands;
  };

  const settleCommands = settleReservation();

  const applyFailure = (
    failure: Extract<
      CommandExecutionResult,
      { kind: "needs_you_error" | "retryable_error" }
    >
  ): TicketControllerStepResult => {
    let failedSpec = commandToResumableSpec(
      entry.command,
      baseWithoutCmd.state
    );
    const reason =
      result.kind === "retryable_error"
        ? `Exhausted ${MAX_COMMAND_RETRIES} retries: ${failure.reason}`
        : failure.reason;
    let recordForNeedsYou = baseWithoutCmd;
    const extraCommands: TicketCommand[] = [...settleCommands];

    const stopAndCollect = (): void => {
      if (stopAndCollectOnExhaustedRetry && isPaid) {
        if (entry.command.kind === "start_sandbox") {
          const stopSeq = nextSeq(recordForNeedsYou.state);
          extraCommands.push({
            kind: "stop_sandbox",
            commandId: formatTicketCommandId(
              recordForNeedsYou.state.ticketKey,
              recordForNeedsYou.state.attempt,
              "stop_sandbox",
              stopSeq
            ),
            ticketKey: recordForNeedsYou.state.ticketKey,
          });
          recordForNeedsYou = {
            ...recordForNeedsYou,
            state: {
              ...recordForNeedsYou.state,
              commandSeq: stopSeq,
            },
          };
        } else {
          extraCommands.push({
            kind: "stop_agent",
            commandId: formatTicketCommandId(
              recordForNeedsYou.state.ticketKey,
              recordForNeedsYou.state.attempt,
              `stop_${entry.command.commandId}`,
              recordForNeedsYou.state.commandSeq
            ),
            targetCommandId: entry.command.commandId,
          });
        }
        extraCommands.push({
          kind: "collect_capacity",
          commandId: formatMoneyCommandId(entry.command.commandId, "collect"),
          targetCommandId: entry.command.commandId,
          reservationId: entry.command.reservationId,
          ...(priorBundledCost > 0
            ? { priorCostMicros: priorBundledCost }
            : {}),
        });
      }
    };

    stopAndCollect();

    if (
      entry.command.kind === "push_branch" &&
      entry.command.purpose === "save_stuck"
    ) {
      // Preserve the original continuation (e.g. run_fixer + review feedback) alongside the retried push.
      const prevStopped = baseWithoutCmd.state.stoppedAt;
      const originalContinuation =
        prevStopped?.kind === "push_branch"
          ? prevStopped.afterPush
          : prevStopped;
      const originalFixLoop =
        prevStopped?.kind === "push_branch"
          ? prevStopped.afterPushFixLoop
          : baseWithoutCmd.state.stoppedFixLoop;
      failedSpec = {
        kind: "push_branch",
        commitSha:
          entry.command.commitSha ?? baseWithoutCmd.state.lastCommitSha ?? "",
        round: entry.command.round,
        ...(originalContinuation ? { afterPush: originalContinuation } : {}),
        ...(originalFixLoop ? { afterPushFixLoop: originalFixLoop } : {}),
      };
      // Keep the sandbox alive so resumed pushes can retry committing/pushing unpushed work.
      recordForNeedsYou = {
        ...baseWithoutCmd,
        state: {
          ...baseWithoutCmd.state,
          sandboxActive: true,
          pendingStopSandboxAfterPush: false,
          resumeState: "fixing",
          stoppedAt: failedSpec,
          stoppedFixLoop: {
            kind: "pushing",
            round: entry.command.round,
            goal: baseWithoutCmd.state.triageVerdict ?? "fix",
            commitSha:
              entry.command.commitSha ??
              baseWithoutCmd.state.lastCommitSha ??
              "",
          },
          stuckReason: reason,
        },
      };
    }

    const outcome = applyTransitionAndRetirements(
      recordForNeedsYou,
      {
        kind: "command_needs_you",
        reason,
        failedCommand: failedSpec,
      },
      extraCommands,
      effectiveCostDelta
    );
    return {
      record: outcome.nextRecord,
      applied: true,
      duplicateDelivery: false,
      rearmAlarm: outcome.nextRecord.pendingCommands.length > 0,
      transition: { from: outcome.from, to: outcome.to },
      retiredCommands: outcome.retiredCommands,
      emittedCommands: outcome.emittedCommands,
    };
  };

  if (result.kind === "needs_you_error" || result.kind === "retryable_error") {
    return applyFailure(result);
  }

  const applyAck = (
    ack: Extract<CommandExecutionResult, { kind: "ack" }>
  ): TicketControllerStepResult => {
    const extraAckCommands: TicketCommand[] = [...settleCommands];
    const openPrAcked =
      entry.command.kind === "open_pr" || Boolean(ack.prOpened);
    let updatedState: TicketState = {
      ...baseWithoutCmd.state,
      hasOpenPr: openPrAcked ? true : baseWithoutCmd.state.hasOpenPr,
      prOpenPending: openPrAcked ? false : baseWithoutCmd.state.prOpenPending,
      openPrDispatchedUnconfirmed: openPrAcked
        ? false
        : baseWithoutCmd.state.openPrDispatchedUnconfirmed,
      prNumber: ack.prNumber ?? baseWithoutCmd.state.prNumber,
      targetRepo: ack.repo ?? baseWithoutCmd.state.targetRepo,
      hasBranch:
        ack.branchPushed === true ? true : baseWithoutCmd.state.hasBranch,
    };

    if (
      entry.command.kind === "push_branch" &&
      entry.command.purpose === "save_stuck" &&
      updatedState.pendingStopSandboxAfterPush &&
      updatedState.sandboxActive
    ) {
      const stopSeq = nextSeq(updatedState);
      extraAckCommands.push({
        kind: "stop_sandbox",
        commandId: formatTicketCommandId(
          updatedState.ticketKey,
          updatedState.attempt,
          "stop_sandbox",
          stopSeq
        ),
        ticketKey: updatedState.ticketKey,
      });
      updatedState = {
        ...updatedState,
        commandSeq: stopSeq,
        hasBranch: true,
        sandboxActive: false,
        pendingStopSandboxAfterPush: false,
      };
    }

    const addedPending = extraAckCommands.map((cmd) => ({
      command: cmd,
      attempt: updatedState.attempt,
      dispatched: false,
      everDispatched: false,
      retries: 0,
    }));
    const nextPending = [...remainingWithoutCmd, ...addedPending];
    const nextTotalSpend = addUsdMicros(
      baseWithoutCmd.totalSpendMicros,
      costMicros
    );

    if (
      entry.command.kind === "gather_evidence" &&
      updatedState.kind === "triaging" &&
      updatedState.pendingTriager
    ) {
      const readyRecord: TicketRecord = {
        ...baseWithoutCmd,
        state: updatedState,
        pendingCommands: nextPending,
        totalSpendMicros: nextTotalSpend,
      };
      const outcome = applyTransitionAndRetirements(readyRecord, {
        kind: "evidence_gathered",
      });
      return {
        record: outcome.nextRecord,
        applied: true,
        duplicateDelivery: false,
        rearmAlarm: outcome.nextRecord.pendingCommands.length > 0,
        transition: { from: outcome.from, to: outcome.to },
        retiredCommands: outcome.retiredCommands,
        emittedCommands: [...extraAckCommands, ...outcome.emittedCommands],
      };
    }

    if (updatedState.queuedAfterCleanup && updatedState.kind !== "stuck") {
      const queued = updatedState.queuedAfterCleanup;
      const cleanupDrained =
        queued.waitFor === "all_cleanup"
          ? !nextPending.some((item) => isCleanupCommandKind(item.command.kind))
          : !nextPending.some((item) => item.command.kind === "stop_sandbox");
      if (cleanupDrained) {
        const drainedRecord: TicketRecord = {
          ...baseWithoutCmd,
          state: {
            ...updatedState,
            queuedAfterCleanup: undefined,
          },
          pendingCommands: nextPending,
          totalSpendMicros: nextTotalSpend,
        };
        const outcome = applyTransitionAndRetirements(
          drainedRecord,
          queued.event,
          [],
          ZERO_USD_MICROS,
          queued.triggerDeliveryId
        );
        return {
          record: outcome.nextRecord,
          applied: true,
          duplicateDelivery: false,
          rearmAlarm: outcome.nextRecord.pendingCommands.length > 0,
          transition: { from: outcome.from, to: outcome.to },
          retiredCommands: outcome.retiredCommands,
          emittedCommands: [...extraAckCommands, ...outcome.emittedCommands],
        };
      }
    }

    return {
      record: {
        ...baseWithoutCmd,
        state: updatedState,
        pendingCommands: nextPending,
        totalSpendMicros: nextTotalSpend,
      },
      applied: true,
      duplicateDelivery: false,
      rearmAlarm: nextPending.length > 0,
      retiredCommands: [],
      emittedCommands: extraAckCommands,
    };
  };

  if (result.kind === "ack") {
    return applyAck(result);
  }

  const applyReconcile = (
    snapshot: ReconcileSnapshot
  ): TicketControllerStepResult => {
    const events = planReconcileEvents(baseWithoutCmd.state, snapshot);
    if (events.length === 0) {
      return {
        record: baseWithoutCmd,
        applied: true,
        duplicateDelivery: false,
        rearmAlarm: baseWithoutCmd.pendingCommands.length > 0,
        retiredCommands: [],
        emittedCommands: [],
      };
    }

    let currentRecord = baseWithoutCmd;
    const allRetired: TicketCommand[] = [];
    const allEmitted: TicketCommand[] = [];
    const initialFrom = baseWithoutCmd.state.kind;
    for (const reconcileEvent of events) {
      const step = applyTransitionAndRetirements(currentRecord, reconcileEvent);
      currentRecord = step.nextRecord;
      allRetired.push(...step.retiredCommands);
      allEmitted.push(...step.emittedCommands);
    }
    return {
      record: currentRecord,
      applied: true,
      duplicateDelivery: false,
      rearmAlarm: currentRecord.pendingCommands.length > 0,
      transition: { from: initialFrom, to: currentRecord.state.kind },
      retiredCommands: allRetired,
      emittedCommands: allEmitted,
    };
  };

  if (result.kind === "reconcile_snapshot") {
    return applyReconcile(result.snapshot);
  }

  if (result.kind !== "event") {
    return {
      record,
      applied: false,
      duplicateDelivery: false,
      droppedReason: "unexpected_collect_result_for_non_money_command",
      rearmAlarm: record.pendingCommands.length > 0,
      retiredCommands: [],
      emittedCommands: [],
    };
  }

  // Enforce the per-attempt ticket budget before dispatching any subsequent paid command.
  const checkBudget = (): TicketControllerStepResult | undefined => {
    const finishesWithoutMoreSpend =
      (entry.command.kind === "run_triager" &&
        result.event.kind === "triaged" &&
        (result.event.verdict === "report" ||
          result.event.verdict === "decline")) ||
      (entry.command.kind === "run_reviewer" &&
        result.event.kind === "reviewer_passed") ||
      result.event.kind === "budget_spent";

    return finishesWithoutMoreSpend ? undefined : stopAtBudget();
  };

  const stopAtBudget = (): TicketControllerStepResult => {
    const budgetSummary = `Reached attempt budget (${formatMicrosToUsd(nextBudgetSpent)} / ${formatMicrosToUsd(baseWithoutCmd.state.budgetLimitMicros)})`;
    let budgetState = baseWithoutCmd.state;
    let budgetEvent: TicketEvent = {
      kind: "budget_spent",
      summary: budgetSummary,
    };

    if (
      entry.command.kind === "run_triager" &&
      result.event.kind === "triaged"
    ) {
      budgetState = {
        ...budgetState,
        triageVerdict:
          result.event.verdict === "instrument" ? "instrument" : "fix",
        targetRepo: result.event.targetRepo ?? budgetState.targetRepo,
      };
      budgetEvent = {
        kind: "budget_spent",
        summary: budgetSummary,
        resumeState: "waiting_slot_and_spend",
      };
    } else if (
      entry.command.kind === "start_sandbox" &&
      result.event.kind === "sandbox_ready"
    ) {
      budgetState = {
        ...budgetState,
        sandboxActive: true,
      };
      budgetEvent = {
        kind: "budget_spent",
        summary: budgetSummary,
        stoppedAt: budgetState.afterSandbox,
      };
    } else if (
      entry.command.kind === "run_fixer" &&
      result.event.kind === "change_submitted"
    ) {
      budgetState = {
        ...budgetState,
        lastCommitSha: result.event.commitSha,
      };
      budgetEvent = {
        kind: "budget_spent",
        summary: budgetSummary,
        stoppedFixLoop: {
          kind: "reviewing",
          round: entry.command.round,
          goal: entry.command.goal,
          commitSha: result.event.commitSha,
        },
        stoppedAt: {
          kind: "run_reviewer",
          commitSha: result.event.commitSha,
          round: entry.command.round,
        },
      };
    } else if (
      entry.command.kind === "run_reviewer" &&
      result.event.kind === "reviewer_sent_back"
    ) {
      const nextRound = entry.command.round + 1;
      const goal = budgetState.triageVerdict ?? "fix";
      budgetState = {
        ...budgetState,
        lastFixRound: nextRound,
      };
      budgetEvent = {
        kind: "budget_spent",
        summary: budgetSummary,
        stoppedFixLoop: {
          kind: "writing",
          round: nextRound,
          goal,
          feedback: result.event.review,
        },
        stoppedAt: {
          kind: "run_fixer",
          goal,
          round: nextRound,
          review: result.event.review,
        },
      };
    }

    const outcome = applyTransitionAndRetirements(
      { ...baseWithoutCmd, state: budgetState },
      budgetEvent,
      settleCommands,
      costMicros
    );
    return {
      record: outcome.nextRecord,
      applied: true,
      duplicateDelivery: false,
      rearmAlarm: outcome.nextRecord.pendingCommands.length > 0,
      transition: {
        from: outcome.from,
        to: outcome.to,
        stopReason: budgetEvent.kind,
      },
      retiredCommands: outcome.retiredCommands,
      emittedCommands: outcome.emittedCommands,
    };
  };

  if (
    isPaidCommand(entry.command) &&
    nextBudgetSpent >= baseWithoutCmd.state.budgetLimitMicros
  ) {
    const stopped = checkBudget();
    if (stopped) {
      return stopped;
    }
  }

  const outcome = applyTransitionAndRetirements(
    baseWithoutCmd,
    result.event,
    settleCommands,
    costMicros
  );
  return {
    record: outcome.nextRecord,
    applied: true,
    duplicateDelivery: false,
    rearmAlarm: outcome.nextRecord.pendingCommands.length > 0,
    transition: { from: outcome.from, to: outcome.to },
    retiredCommands: outcome.retiredCommands,
    emittedCommands: outcome.emittedCommands,
  };
};

/** Converts a Ticket request_capacity command payload directly into a CapacityEvent. */
export const toCapacityRequestEvent = (
  command: Extract<TicketCommand, { readonly kind: "request_capacity" }>
): { readonly kind: "request"; readonly request: CapacityRequest } => ({
  kind: "request",
  request: command.request,
});

/** Helper type linking Capacity grant notifications back to Ticket capacity_granted events. */
export const capacityGrantToTicketEvent = (
  command: CapacityCommand
): TicketEvent => ({
  kind: "capacity_granted",
  requestId: command.grant.requestId,
  slotGrantId: command.grant.slotGrantId,
  reservationId: command.grant.reservationId,
});
