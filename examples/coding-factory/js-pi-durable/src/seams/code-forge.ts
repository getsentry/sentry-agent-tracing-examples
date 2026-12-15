// Where the code lives and changes are reviewed (PRD 8, `defineForge`). GitHub is built in (src/runtime/github-forge.ts).
import type { DeliveryId, PullRequestStatus } from "../core/factory-types.ts";

/** Verified pull request or CI webhook decoded by a CodeForge implementation. */
export type VerifiedForgeWebhook =
  | {
      readonly kind: "pr_merged";
      readonly deliveryId: DeliveryId;
      readonly branch: string;
      readonly prNumber: number;
      readonly repo: string;
      readonly mergeCommitSha?: string;
      readonly mergedAt?: string;
    }
  | {
      readonly kind: "pr_closed";
      readonly deliveryId: DeliveryId;
      readonly branch: string;
      readonly prNumber: number;
      readonly repo: string;
    }
  | {
      readonly kind: "ci_completed";
      readonly deliveryId: DeliveryId;
      readonly branch: string;
      readonly repo: string;
      readonly conclusion: "success" | "failure" | "cancelled";
      readonly logExcerpt?: string;
      readonly checkSuiteId: number;
      readonly headSha: string;
    }
  | {
      readonly kind: "pr_feedback";
      readonly deliveryId: DeliveryId;
      readonly branch: string;
      readonly prNumber: number;
      readonly repo: string;
      readonly commentBody: string;
      readonly authorHasWriteAccess: boolean;
      readonly isBotAuthor: boolean;
    };

/** Current pull request status read from the forge during reconcile. */
export interface ForgePullRequestSnapshot {
  readonly mergeCommitSha?: string;
  readonly mergedAt?: string;
  readonly status: PullRequestStatus;
  readonly prNumber?: number;
  readonly prUrl?: string;
}

/** A failed call to a forge: `retryable` may pass later; `needs_you` won't until a person acts. */
export class ForgeCallError extends Error {
  readonly retry: "retryable" | "needs_you";
  readonly reason: string;
  readonly status?: number;

  constructor(
    retry: "retryable" | "needs_you",
    reason: string,
    status?: number
  ) {
    super(reason);
    this.retry = retry;
    this.reason = reason;
    this.status = status;
    this.name = "ForgeCallError";
  }
}

/** The branch a ticket's change is on. */
export interface TicketBranch {
  readonly repo: string;
  readonly branch: string;
}

export interface OpenPullRequestInput extends TicketBranch {
  readonly title: string;
  readonly body: string;
}

/** One system that holds the code. Every call is safe to send twice (PRD 6.7). */
export interface CodeForge {
  /** Its webhook route is `/api/webhooks/<name>`. */
  readonly name: string;
  /** Verifies one delivery and hands it to its ticket, answering once it's saved. */
  receiveWebhook: (request: Request) => Promise<Response>;
  readPullRequest: (ticket: TicketBranch) => Promise<ForgePullRequestSnapshot>;
  /** Opens a draft pull request into the default branch, or returns the one already open. */
  openDraftPullRequest: (
    input: OpenPullRequestInput
  ) => Promise<{ readonly prNumber: number; readonly prUrl: string }>;
  /** Closes any pull request open from the branch. */
  closePullRequest: (ticket: TicketBranch) => Promise<void>;
  deleteBranch: (ticket: TicketBranch) => Promise<void>;
}
