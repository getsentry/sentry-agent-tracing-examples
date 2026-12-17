import type {
  DeliveryId,
  FactoryStage,
  TicketKey,
} from "../core/factory-types.ts";
import { hasText } from "../core/text.ts";
import type { VerifiedForgeWebhook } from "../seams/code-forge.ts";
import type { SourceWebhook } from "../seams/ticket-source.ts";
import { parseFactoryBranchName } from "./command-id.ts";
import { isFactoryReadyForWebhooks } from "./setup-machine.ts";
import type { SetupState } from "./setup-machine.ts";
import type { TicketEvent, TicketStateKind } from "./ticket-machine.ts";

/** Reason logged when webhook intake intentionally drops a delivery. */
export type IntakeDropReason =
  | "setup_not_ready"
  | "unconfigured_project"
  | "assigned_to_other"
  | "issue_created_without_handoff"
  | "unknown_ticket"
  | "not_a_regression"
  | "self_comment"
  | "not_factory_branch"
  | "wrong_stage"
  | "wrong_repo"
  | "ci_not_failed"
  | "unauthorized_commenter";

/** Pure intake decision routing a verified webhook to a new ticket, existing ticket, or drop. */
export type IntakeDecision =
  | {
      readonly kind: "drop";
      readonly deliveryId: DeliveryId;
      readonly reason: IntakeDropReason;
    }
  | {
      readonly kind: "deliver";
      readonly deliveryId: DeliveryId;
      readonly ticketKey: TicketKey;
      readonly target: "new" | "existing";
      readonly routedOutsideConfig: boolean;
      readonly event: TicketEvent;
    };

/** Inputs inspected by intakeWebhook to classify a verified ticket-source or forge webhook. */
export interface IntakeInput {
  readonly setupState: SetupState;
  readonly stage: FactoryStage;
  readonly configuredProjects: readonly string[];
  readonly knownTickets: Readonly<
    Record<string, { readonly kind: TicketStateKind; readonly repo?: string }>
  >;
  readonly ticketKeyByBranch: Readonly<Record<string, TicketKey>>;
  readonly ticketKeyByRepoBranch?: Readonly<Record<string, TicketKey>>;
  readonly factoryTeamSlug?: string;
  readonly webhook:
    | { readonly from: "source"; readonly payload: SourceWebhook }
    | { readonly from: "forge"; readonly payload: VerifiedForgeWebhook };
}

const hasExistingTicket = (
  knownTickets: Readonly<Record<string, { readonly kind: TicketStateKind }>>,
  ticketKey: TicketKey
): boolean => {
  const existing = knownTickets[ticketKey];
  return Boolean(existing && existing.kind !== "none");
};

/** Pure function routing one verified ticket-source or forge webhook to a ticket event or drop reason (PRD section 6.3). */
export const intakeWebhook = (input: IntakeInput): IntakeDecision => {
  const { deliveryId } = input.webhook.payload;
  if (!isFactoryReadyForWebhooks(input.setupState)) {
    return { kind: "drop", deliveryId, reason: "setup_not_ready" };
  }

  const factoryTeamSlug = input.factoryTeamSlug ?? "factory";

  const sourceDecision = (payload: SourceWebhook): IntakeDecision => {
    if (!input.configuredProjects.includes(payload.projectSlug)) {
      return { kind: "drop", deliveryId, reason: "unconfigured_project" };
    }

    const exists = hasExistingTicket(input.knownTickets, payload.ticketKey);
    const target: "new" | "existing" = exists ? "existing" : "new";

    switch (payload.kind) {
      case "handed_off": {
        return {
          kind: "deliver",
          deliveryId,
          ticketKey: payload.ticketKey,
          target,
          routedOutsideConfig: payload.routedOutsideConfig,
          event: {
            kind: "alert_fired",
            issueUrl: payload.issueUrl,
            title: payload.title,
            handedOffBy: payload.handedOffBy,
            eventNotBefore: payload.eventNotBefore,
          },
        };
      }

      case "issue_created": {
        if (payload.assigneeTeam !== factoryTeamSlug) {
          return {
            kind: "drop",
            deliveryId,
            reason: "issue_created_without_handoff",
          };
        }
        return {
          kind: "deliver",
          deliveryId,
          ticketKey: payload.ticketKey,
          target,
          routedOutsideConfig: false,
          event: {
            kind: "assigned",
            issueUrl: payload.issueUrl,
            title: payload.title,
          },
        };
      }

      case "issue_assigned": {
        if (payload.assigneeTeam !== factoryTeamSlug) {
          return { kind: "drop", deliveryId, reason: "assigned_to_other" };
        }
        return {
          kind: "deliver",
          deliveryId,
          ticketKey: payload.ticketKey,
          target,
          routedOutsideConfig: false,
          event: {
            kind: "assigned",
            issueUrl: payload.issueUrl,
            title: payload.title,
          },
        };
      }

      case "issue_resolved": {
        if (!exists) {
          return { kind: "drop", deliveryId, reason: "unknown_ticket" };
        }
        return {
          kind: "deliver",
          deliveryId,
          ticketKey: payload.ticketKey,
          target: "existing",
          routedOutsideConfig: false,
          event: { kind: "issue_resolved" },
        };
      }

      case "issue_ignored": {
        if (!exists) {
          return { kind: "drop", deliveryId, reason: "unknown_ticket" };
        }
        return {
          kind: "deliver",
          deliveryId,
          ticketKey: payload.ticketKey,
          target: "existing",
          routedOutsideConfig: false,
          event: { kind: "issue_ignored" },
        };
      }

      case "issue_reopened": {
        if (!exists) {
          return { kind: "drop", deliveryId, reason: "unknown_ticket" };
        }
        if (!payload.regressed) {
          return { kind: "drop", deliveryId, reason: "not_a_regression" };
        }
        return {
          kind: "deliver",
          deliveryId,
          ticketKey: payload.ticketKey,
          target: "existing",
          routedOutsideConfig: false,
          event: {
            kind: "issue_regressed",
            eventNotBefore: payload.eventNotBefore,
          },
        };
      }

      case "issue_comment": {
        if (payload.isBotAuthor) {
          return { kind: "drop", deliveryId, reason: "self_comment" };
        }
        if (!exists) {
          return { kind: "drop", deliveryId, reason: "unknown_ticket" };
        }
        return {
          kind: "deliver",
          deliveryId,
          ticketKey: payload.ticketKey,
          target: "existing",
          routedOutsideConfig: false,
          event: {
            kind: "issue_commented",
            comment: payload.commentBody,
          },
        };
      }
      default: {
        throw new Error("Unexpected source webhook");
      }
    }
  };

  if (input.webhook.from === "source") {
    return sourceDecision(input.webhook.payload);
  }

  const forgeDecision = (payload: VerifiedForgeWebhook): IntakeDecision => {
    const parsedBranch = parseFactoryBranchName(payload.branch);
    if (!parsedBranch) {
      return { kind: "drop", deliveryId, reason: "not_factory_branch" };
    }
    if (parsedBranch.stage !== input.stage) {
      return { kind: "drop", deliveryId, reason: "wrong_stage" };
    }

    const repoBranchKey = `${payload.repo}:${payload.branch}`;
    let ticketKey: TicketKey | undefined;
    if (input.ticketKeyByRepoBranch) {
      ticketKey = input.ticketKeyByRepoBranch[repoBranchKey];
      if (!ticketKey && input.ticketKeyByBranch[payload.branch]) {
        return { kind: "drop", deliveryId, reason: "wrong_repo" };
      }
    } else {
      ticketKey = input.ticketKeyByBranch[payload.branch];
    }
    if (!ticketKey || !hasExistingTicket(input.knownTickets, ticketKey)) {
      return { kind: "drop", deliveryId, reason: "unknown_ticket" };
    }
    const existingTicket = input.knownTickets[ticketKey];
    if (
      !hasText(existingTicket?.repo) ||
      existingTicket.repo !== payload.repo
    ) {
      return { kind: "drop", deliveryId, reason: "wrong_repo" };
    }

    switch (payload.kind) {
      case "pr_merged": {
        return {
          kind: "deliver",
          deliveryId,
          ticketKey,
          target: "existing",
          routedOutsideConfig: false,
          event: {
            kind: "pr_merged",
            prNumber: payload.prNumber,
            mergeCommitSha: payload.mergeCommitSha,
            mergedAt: payload.mergedAt,
            repo: payload.repo,
          },
        };
      }

      case "pr_closed": {
        return {
          kind: "deliver",
          deliveryId,
          ticketKey,
          target: "existing",
          routedOutsideConfig: false,
          event: {
            kind: "pr_closed",
            prNumber: payload.prNumber,
            repo: payload.repo,
          },
        };
      }

      case "ci_completed": {
        if (payload.conclusion !== "failure") {
          return { kind: "drop", deliveryId, reason: "ci_not_failed" };
        }
        return {
          kind: "deliver",
          deliveryId,
          ticketKey,
          target: "existing",
          routedOutsideConfig: false,
          event: {
            kind: "ci_failed",
            logExcerpt: payload.logExcerpt ?? "CI failed",
            checkSuiteId: payload.checkSuiteId,
            repo: payload.repo,
            headSha: payload.headSha,
          },
        };
      }

      case "pr_feedback": {
        if (payload.isBotAuthor) {
          return { kind: "drop", deliveryId, reason: "self_comment" };
        }
        if (!payload.authorHasWriteAccess) {
          return { kind: "drop", deliveryId, reason: "unauthorized_commenter" };
        }
        return {
          kind: "deliver",
          deliveryId,
          ticketKey,
          target: "existing",
          routedOutsideConfig: false,
          event: {
            kind: "changes_requested",
            comment: payload.commentBody,
            prNumber: payload.prNumber,
            repo: payload.repo,
          },
        };
      }
      default: {
        throw new Error("Unexpected forge webhook");
      }
    }
  };

  return forgeDecision(input.webhook.payload);
};
