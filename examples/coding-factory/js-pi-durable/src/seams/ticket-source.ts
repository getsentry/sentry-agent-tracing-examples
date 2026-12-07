import type {
  CommandId,
  DeliveryId,
  EvidenceBundle,
  IssueStatus,
  TicketKey,
} from "../core/factory-types.ts";

/** Raw incoming webhook payload and headers prior to signature verification and parsing. */
export interface RawWebhookRequest {
  readonly headers: Readonly<Record<string, string>>;
  readonly rawBody: string;
}

/** Verified issue webhook decoded by a TicketSource implementation. */
export type VerifiedSourceWebhook =
  | {
      readonly kind: "event_alert";
      readonly deliveryId: DeliveryId;
      readonly ticketKey: TicketKey;
      readonly projectSlug: string;
      readonly monitorName?: string;
      readonly routedOutsideConfig: boolean;
      readonly issueUrl: string;
      readonly title: string;
    }
  | {
      readonly kind: "issue_created";
      readonly deliveryId: DeliveryId;
      readonly ticketKey: TicketKey;
      readonly projectSlug: string;
      readonly assigneeTeam?: string;
      readonly issueUrl: string;
      readonly title: string;
    }
  | {
      readonly kind: "issue_assigned";
      readonly deliveryId: DeliveryId;
      readonly ticketKey: TicketKey;
      readonly projectSlug: string;
      readonly assigneeTeam: string;
      readonly issueUrl: string;
      readonly title: string;
    }
  | {
      readonly kind: "issue_resolved";
      readonly deliveryId: DeliveryId;
      readonly ticketKey: TicketKey;
      readonly projectSlug: string;
    }
  | {
      readonly kind: "issue_ignored";
      readonly deliveryId: DeliveryId;
      readonly ticketKey: TicketKey;
      readonly projectSlug: string;
    }
  | {
      readonly kind: "issue_unresolved";
      readonly deliveryId: DeliveryId;
      readonly ticketKey: TicketKey;
      readonly projectSlug: string;
      readonly regressed: boolean;
    }
  | {
      readonly kind: "issue_comment";
      readonly deliveryId: DeliveryId;
      readonly ticketKey: TicketKey;
      readonly projectSlug: string;
      readonly commentBody: string;
      readonly isBotAuthor: boolean;
    };

/** Current issue status read directly from the issue tracker during reconcile. */
export interface SourceIssueSnapshot {
  readonly ticketKey: TicketKey;
  readonly status: IssueStatus;
  readonly issueUrl: string;
  readonly title: string;
  readonly projectSlug: string;
}

/** Parameters for idempotently claiming an issue for the factory. */
export interface ClaimIssueInput {
  readonly ticketKey: TicketKey;
  readonly teamSlug: string;
  readonly commandId: CommandId;
}

/** Parameters for posting an idempotent status or findings note on an issue. */
export interface PostIssueNoteInput {
  readonly ticketKey: TicketKey;
  readonly body: string;
  readonly commandId: CommandId;
}

/** Seam interface for issue trackers (default: Sentry) supplying work and evidence to Loop 1. */
export interface TicketSource {
  readonly name: string;
  readonly projects: readonly string[];
  readonly takeIssuesFrom: readonly string[];
  decodeWebhook(request: RawWebhookRequest): Promise<VerifiedSourceWebhook | null>;
  gatherEvidence(ticketKey: TicketKey): Promise<EvidenceBundle>;
  readIssueStatus(ticketKey: TicketKey): Promise<SourceIssueSnapshot>;
  claimIssue(input: ClaimIssueInput): Promise<void>;
  postIssueNote(input: PostIssueNoteInput): Promise<void>;
}
