// Where tickets come from (PRD 8, `defineSource`). Sentry is built in
// (src/runtime/sentry-source.ts); a Linear or GitHub Issues source implements the same interface
// and gets its own `/api/webhooks/<name>` route. Nothing past this seam knows which source a
// ticket came from.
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

/** One verified delivery from a source, in the factory's words. `issue` is the source's item. */
export type SourceWebhook =
  | {
      /** The source's own rule handed the issue over, such as a Sentry alert. */
      readonly kind: "handed_off";
      readonly deliveryId: DeliveryId;
      readonly ticketKey: TicketKey;
      readonly projectSlug: string;
      /** The rule's name, as the source shows it. */
      readonly handedOffBy: string;
      /** Earliest occurrence that can explain this delivery, in ISO 8601. */
      readonly eventNotBefore?: string;
      /** True when someone pointed a rule the factory didn't create at it (PRD 7.2). */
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
      readonly kind: "issue_reopened";
      readonly deliveryId: DeliveryId;
      readonly ticketKey: TicketKey;
      readonly projectSlug: string;
      /** The problem came back on its own, as opposed to a person reopening it. */
      readonly regressed: boolean;
      readonly eventNotBefore?: string;
    }
  | {
      readonly kind: "issue_comment";
      readonly deliveryId: DeliveryId;
      readonly ticketKey: TicketKey;
      readonly projectSlug: string;
      readonly commentBody: string;
      readonly isBotAuthor: boolean;
    };

/** An issue's current state, read from its source. */
export interface SourceIssue {
  readonly ticketKey: TicketKey;
  readonly status: IssueStatus;
  readonly issueUrl: string;
  readonly title: string;
  readonly projectSlug: string;
}

/** A failed call to a source: `retryable` may pass later; `needs_you` won't until a person acts. */
export class SourceCallError extends Error {
  readonly retry: "retryable" | "needs_you";
  readonly reason: string;

  constructor(retry: "retryable" | "needs_you", reason: string) {
    super(reason);
    this.retry = retry;
    this.reason = reason;
    this.name = "SourceCallError";
  }
}

/** One system tickets come from. Evidence gathering joins it with the agents (PR 3b). */
export interface TicketSource {
  /** Its webhook route is `/api/webhooks/<name>`; its ticket keys are `<name>:<id>`, except Sentry's. */
  readonly name: string;
  /** The projects this stage takes issues from. */
  readonly projects: readonly string[];
  /**
   * Verifies one delivery and hands it on, answering once it's saved (PRD 6.3). The source may
   * keep it first when it can't name the ticket yet, as Sentry's Issue Inbox does.
   */
  receiveWebhook: (request: Request) => Promise<Response>;
  readIssue: (ticketKey: TicketKey) => Promise<SourceIssue>;
  /** Marks the issue as the factory's, idempotently. */
  claimIssue: (input: {
    readonly ticketKey: TicketKey;
    readonly teamSlug: string;
  }) => Promise<void>;
  /** Posts a note on the issue; a second call with the same command id posts nothing. */
  postNote: (input: {
    readonly ticketKey: TicketKey;
    readonly body: string;
    readonly commandId: CommandId;
  }) => Promise<void>;
  /** What the triager and fixer read about the issue: its latest event and the signals around it (PRD 7.1). */
  gatherEvidence: (
    ticketKey: TicketKey,
    eventNotBefore?: string
  ) => Promise<EvidenceBundle>;
}

/** Sentry's short IDs carry no prefix; every other source's keys look like `linear:ENG-12` (PRD 2). */
export const sourceNameOfTicketKey = (ticketKey: TicketKey): string => {
  const colon = ticketKey.indexOf(":");
  return colon > 0 ? ticketKey.slice(0, colon) : "sentry";
};
