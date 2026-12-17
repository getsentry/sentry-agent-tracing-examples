import * as Brand from "effect/Brand";

import type { MonitorEvidence } from "./monitor.ts";
/** How a stage pays for model calls. */
export const MODEL_ROUTES = ["openrouter", "direct"] as const;
export type ModelRoute = (typeof MODEL_ROUTES)[number];

/** Branded Sentry issue short ID (or prefixed external ticket ID) identifying one ticket. */
export type TicketKey = Brand.Branded<string, "TicketKey">;

/** Branded webhook delivery ID used for idempotent intake and trace correlation. */
export type DeliveryId = Brand.Branded<string, "DeliveryId">;

/** Branded idempotent command ID scoped to ticket key, attempt, command name, and round. */
export type CommandId = Brand.Branded<string, "CommandId">;

/** Branded Capacity request ID used to deduplicate slot and daily spend reservations. */
export type CapacityRequestId = Brand.Branded<string, "CapacityRequestId">;

/** Non-negative integer USD amount in microdollars ($1 = 1_000_000) to avoid floating-point drift. */
export type UsdMicros = Brand.Branded<number, "UsdMicros">;

/** Human-readable dollar string used in factory rules config, such as "$20". */
export type UsdAmountString = `$${number}`;

/** Agent role name matching gen_ai.agent.name and example.yaml. */
export type AgentRole = "triager" | "fixer" | "reviewer";

/** Deployment stage name ("prod" or preview stage "pr-N") isolating branches and webhooks. */
export type FactoryStage = "prod" | `pr-${number}`;

/** Outcome decided by the triager agent. */
export type TriageVerdict = "fix" | "instrument" | "report" | "decline";

/** Upstream issue status observed when reconciling out-of-order webhooks. */
export type IssueStatus = "unresolved" | "resolved" | "ignored";

/** Upstream pull request status observed when reconciling out-of-order webhooks. */
export type PullRequestStatus = "none" | "open" | "merged" | "closed";

/** Telemetry signal categories inspected while gathering issue evidence. */
export type EvidenceSignalKind =
  | "event"
  | "trace"
  | "logs"
  | "trend"
  | "release"
  | "replay";

/** Microdollars equal to one US dollar. */
export const MICROS_PER_USD = 1_000_000;

const makeTicketKey = Brand.nominal<TicketKey>();
const makeDeliveryId = Brand.nominal<DeliveryId>();
const makeCommandId = Brand.nominal<CommandId>();
const makeCapacityRequestId = Brand.nominal<CapacityRequestId>();
const makeUsdMicros = Brand.nominal<UsdMicros>();
/** Wraps a non-empty string as a branded TicketKey. */
export const asTicketKey = (value: string): TicketKey => {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new Error(
      `Invalid ticket key: expected non-empty string, received "${value}"`
    );
  }
  return makeTicketKey(trimmed);
};

/** Wraps a non-empty string as a branded DeliveryId. */
export const asDeliveryId = (value: string): DeliveryId => {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new Error(
      `Invalid webhook delivery id: expected non-empty string, received "${value}"`
    );
  }
  return makeDeliveryId(trimmed);
};

/** Wraps a non-empty string as a branded CommandId. */
export const asCommandId = (value: string): CommandId => {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new Error(
      `Invalid command id: expected non-empty string, received "${value}"`
    );
  }
  return makeCommandId(trimmed);
};

/** Wraps a non-empty string as a branded CapacityRequestId. */
export const asCapacityRequestId = (value: string): CapacityRequestId => {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new Error(
      `Invalid capacity request id: expected non-empty string, received "${value}"`
    );
  }
  return makeCapacityRequestId(trimmed);
};

/** Validates and wraps a non-negative integer microdollar amount ($1 = 1_000_000). */
export const asUsdMicros = (value: number): UsdMicros => {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(
      `Invalid USD microdollar value: expected non-negative safe integer, received ${value}`
    );
  }
  return makeUsdMicros(value);
};

export const ZERO_USD_MICROS = asUsdMicros(0);

/** Sums two microdollar amounts using integer arithmetic. */
export const addUsdMicros = (left: UsdMicros, right: UsdMicros): UsdMicros =>
  asUsdMicros(left + right);

/** Evidence gathered around an issue before running triager and fixer. */
export interface EvidenceBundle {
  readonly ticketKey: TicketKey;
  readonly issueTitle: string;
  readonly issueUrl: string;
  readonly mappedSource?: { readonly repo: string; readonly path: string };
  readonly sourceWarning?: string;
  readonly factoryReview?: {
    readonly observation?: string;
    readonly stuckTickets?: readonly {
      readonly ticket: string;
      readonly cause: string;
      readonly traceUrl: string;
    }[];
  };
  readonly monitor?: MonitorEvidence;
  readonly latestEvent: Record<string, unknown> | null;
  readonly trace: Record<string, unknown> | null;
  readonly logs: readonly Record<string, unknown>[] | null;
  readonly trend: readonly Record<string, unknown>[] | null;
  readonly suspectRelease: Record<string, unknown> | null;
  readonly replay: Record<string, unknown> | null;
  readonly missingSignals: readonly EvidenceSignalKind[];
}

/** Current external issue and pull request state read during ticket reconciliation. */
export interface ReconcileSnapshot {
  readonly mergeCommitSha?: string;
  readonly mergedAt?: string;
  readonly issueStatus: IssueStatus;
  readonly prStatus: PullRequestStatus;
  readonly prNumber?: number;
  readonly prUrl?: string;
  readonly repo?: string;
}

/** Typed result submitted by the triager agent via submit_triage. */
export type TriagerResult =
  | {
      readonly verdict: "fix";
      readonly summary: string;
      readonly targetRepo: string;
      readonly rootCauseHypothesis: string;
    }
  | {
      readonly verdict: "instrument";
      readonly summary: string;
      readonly targetRepo: string;
      readonly missingSignals: readonly EvidenceSignalKind[];
    }
  | {
      readonly verdict: "report";
      readonly summary: string;
      readonly findings: string;
    }
  | {
      readonly verdict: "decline";
      readonly summary: string;
      readonly reason: string;
    };

/** Typed result submitted by the fixer agent via submit_fix. */
export type FixerResult =
  | {
      readonly outcome: "change_submitted";
      readonly commitSha: string;
      readonly summary: string;
      readonly testCommand: string;
    }
  | {
      readonly outcome: "needs_you";
      readonly reason: string;
      readonly summary: string;
    };

/** Typed result submitted by the reviewer agent via submit_review. */
export type ReviewerResult =
  | {
      readonly decision: "passed";
      readonly summary: string;
      readonly prTitle: string;
      readonly prSummary: string;
    }
  | {
      readonly decision: "sent_back";
      readonly review: string;
    };

/** Maps each agent role to its typed submit_* result payload. */
export interface AgentResultByRole {
  readonly triager: TriagerResult;
  readonly fixer: FixerResult;
  readonly reviewer: ReviewerResult;
}

/** Per-repository factory rules loaded only from the target repo's default branch. */
export interface RepoFactoryGuide {
  readonly setupCommands: readonly string[];
  readonly testCommands: readonly string[];
  readonly agentNotes: string;
  readonly allowedHosts: readonly string[];
  readonly allowWorkflowEdits: boolean;
}
