import type {
  CommandId,
  DeliveryId,
  PullRequestStatus,
  RepoFactoryGuide,
  TicketKey,
} from "../core/factory-types.ts";
import type { RawWebhookRequest } from "./ticket-source.ts";

/** Verified pull request or CI webhook decoded by a CodeForge implementation. */
export type VerifiedForgeWebhook =
  | {
      readonly kind: "pr_merged";
      readonly deliveryId: DeliveryId;
      readonly branch: string;
      readonly prNumber: number;
      readonly repo: string;
      readonly mergeCommitSha?: string;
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
  readonly status: PullRequestStatus;
  readonly prNumber?: number;
  readonly prUrl?: string;
  readonly headBranch: string;
}

/** Parameters for idempotently opening a draft pull request for a ticket branch. */
export interface OpenDraftPullRequestInput {
  readonly ticketKey: TicketKey;
  readonly repo: string;
  readonly branch: string;
  readonly baseBranch: string;
  readonly title: string;
  readonly body: string;
  readonly commandId: CommandId;
}

/** Reference identifying an open or newly created pull request on a code forge. */
export interface PullRequestReference {
  readonly prNumber: number;
  readonly prUrl: string;
  readonly repo: string;
  readonly branch: string;
}

/** Seam interface for source code forges (default: GitHub) managing branches, PRs, and CI signals. */
export interface CodeForge {
  readonly name: string;
  readonly repos?: readonly string[];
  decodeWebhook(request: RawWebhookRequest): Promise<VerifiedForgeWebhook | null>;
  readPullRequestStatus(repo: string, branch: string): Promise<ForgePullRequestSnapshot>;
  openDraftPullRequest(input: OpenDraftPullRequestInput): Promise<PullRequestReference>;
  closePullRequest(repo: string, prNumber: number, commandId: CommandId): Promise<void>;
  deleteBranch(repo: string, branch: string, commandId: CommandId): Promise<void>;
  readFactoryGuide(repo: string, defaultBranch: string): Promise<RepoFactoryGuide | null>;
}
