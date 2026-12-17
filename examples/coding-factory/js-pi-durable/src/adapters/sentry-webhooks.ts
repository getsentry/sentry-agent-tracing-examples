// Decodes Sentry internal-integration webhooks into what intake needs (PRD section 6.3).
// Shapes checked against real deliveries recorded on 2026-12-10 (fixtures/).

import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { asDeliveryId, asTicketKey } from "../core/factory-types.ts";
import type { DeliveryId } from "../core/factory-types.ts";
import { hasText, nonEmpty } from "../core/text.ts";
import type { SourceWebhook } from "../seams/ticket-source.ts";

/** The name every hand-off alert the factory creates starts with (alchemy.run.ts). */
export const HANDOFF_ALERT_PREFIX = "factory: hand-off";

/**
 * A delivery that identifies an issue indirectly, by incident identifier or numeric issue ID.
 * The issue inbox looks up the short ID (the ticket key) before handing it to the ticket.
 */
export type IssueIdWebhook =
  | {
      readonly kind: "metric_alert";
      readonly deliveryId: DeliveryId;
      readonly incidentIdentifier: string;
      readonly projectSlug: string;
      readonly ruleName: string;
    }
  | {
      readonly kind: "event_alert";
      readonly eventNotBefore?: string;
      readonly deliveryId: DeliveryId;
      readonly issueId: string;
      readonly projectSlug: string;
      readonly ruleName: string;
    }
  | {
      readonly kind: "issue_comment";
      readonly deliveryId: DeliveryId;
      readonly issueId: string;
      readonly projectSlug: string;
      readonly commentBody: string;
      readonly isBotAuthor: boolean;
    };

/** What one delivery becomes before intake: a ticket webhook, one that needs the short ID, or nothing. */
export type DecodedSentryWebhook =
  | {
      readonly route: "ticket";
      readonly webhook: Exclude<
        SourceWebhook,
        { kind: "handed_off" | "issue_comment" }
      >;
    }
  | { readonly route: "inbox"; readonly webhook: IssueIdWebhook }
  | { readonly route: "drop"; readonly reason: string };

const IssueProject = Schema.Struct({ id: Schema.String, slug: Schema.String });

const Issue = Schema.Struct({
  id: Schema.String,
  shortId: Schema.String,
  title: Schema.String,
  status: Schema.String,
  substatus: Schema.optional(Schema.NullOr(Schema.String)),
  web_url: Schema.optional(Schema.String),
  permalink: Schema.optional(Schema.NullOr(Schema.String)),
  // sentry-manual: operator-evidence
  lastSeen: Schema.optional(Schema.NullOr(Schema.String)),
  // sentry-manual-end
  project: IssueProject,
  assignedTo: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        type: Schema.String,
        id: Schema.optional(Schema.String),
        name: Schema.optional(Schema.String),
      })
    )
  ),
});

const IssueWebhook = Schema.Struct({
  action: Schema.String,
  data: Schema.Struct({ issue: Issue }),
});

const EventAlertWebhook = Schema.Struct({
  action: Schema.String,
  data: Schema.Struct({
    triggered_rule: Schema.String,
    event: Schema.Struct({
      issue_id: Schema.String,
      project: Schema.Number,
      // sentry-manual: operator-evidence
      datetime: Schema.optional(Schema.NullOr(Schema.String)),
      // sentry-manual-end
    }),
  }),
});

// sentry-manual: monitor-evidence
// An incident's id, identifier and issue id are three different numbers.
const MetricAlertWebhook = Schema.Struct({
  action: Schema.Literals(["critical", "warning", "open"]),
  data: Schema.Struct({
    metric_alert: Schema.Struct({
      identifier: Schema.Union([Schema.String, Schema.Number]),
      projects: Schema.Array(Schema.String),
      title: Schema.optional(Schema.String),
      alert_rule: Schema.optional(
        Schema.NullOr(Schema.Struct({ name: Schema.String }))
      ),
    }),
  }),
});

export const inboxId = (webhook: IssueIdWebhook): string =>
  webhook.kind === "metric_alert"
    ? `incident:${webhook.incidentIdentifier}`
    : webhook.issueId;
// sentry-manual-end

const CommentWebhook = Schema.Struct({
  action: Schema.String,
  actor: Schema.optional(Schema.Struct({ type: Schema.String })),
  data: Schema.Struct({
    issue_id: Schema.Union([Schema.String, Schema.Number]),
    project_slug: Schema.String,
    comment: Schema.String,
  }),
});

/** The Sentry projects a stage watches: slug for issue webhooks, numeric id for alert webhooks. */
export interface WatchedProjects {
  readonly slugs: ReadonlySet<string>;
  readonly alerts: ReadonlySet<string>;
  readonly slugById: Readonly<Record<string, string>>;
}

/**
 * Turns one verified delivery into a ticket webhook. Internal integrations receive issues from
 * every project in the org, so anything outside `watched` is dropped here.
 */
export const decodeSentryWebhook = (
  resource: string,
  requestId: string,
  body: unknown,
  watched: WatchedProjects
): DecodedSentryWebhook => {
  const deliveryId = asDeliveryId(requestId);

  // sentry-manual: monitor-evidence
  const monitorAlert = (): DecodedSentryWebhook => {
    // Resolution comes through issue.resolved, just as for an error issue.
    const alert = Schema.decodeUnknownOption(MetricAlertWebhook)(body);
    if (Option.isNone(alert)) {
      return { route: "drop", reason: "not_an_open_metric_alert" };
    }
    const metric = alert.value.data.metric_alert;
    const [projectSlug] = metric.projects;
    if (
      metric.projects.length !== 1 ||
      !hasText(projectSlug) ||
      !watched.slugs.has(projectSlug)
    ) {
      return { route: "drop", reason: "unconfigured_project" };
    }
    const incidentIdentifier = String(metric.identifier);
    if (!/^\d+$/u.test(incidentIdentifier)) {
      return { route: "drop", reason: "invalid_incident" };
    }
    return {
      route: "inbox",
      webhook: {
        kind: "metric_alert",
        deliveryId,
        projectSlug,
        incidentIdentifier,
        ruleName: metric.alert_rule?.name ?? metric.title ?? "Metric alert",
      },
    };
  };

  // Disabling automatic intake must also stop alerts sent outside the managed workflow.
  const automatic = (delivery: DecodedSentryWebhook): DecodedSentryWebhook =>
    delivery.route === "inbox" &&
    !watched.alerts.has(delivery.webhook.projectSlug)
      ? { route: "drop", reason: "assignment_only" }
      : delivery;

  if (resource === "metric_alert") {
    return automatic(monitorAlert());
  }
  // sentry-manual-end

  const issueAlert = (): DecodedSentryWebhook => {
    const alert = Schema.decodeUnknownOption(EventAlertWebhook)(body);
    if (Option.isNone(alert) || alert.value.action !== "triggered") {
      return { route: "drop", reason: "unrecognized_event_alert" };
    }
    const projectSlug =
      watched.slugById[String(alert.value.data.event.project)];
    if (!hasText(projectSlug)) {
      return { route: "drop", reason: "unconfigured_project" };
    }
    return {
      route: "inbox",
      webhook: {
        kind: "event_alert",
        deliveryId,
        issueId: alert.value.data.event.issue_id,
        // sentry-manual: operator-evidence
        eventNotBefore: nonEmpty(alert.value.data.event.datetime),
        // sentry-manual-end
        projectSlug,
        ruleName: alert.value.data.triggered_rule,
      },
    };
  };

  if (resource === "event_alert") {
    return automatic(issueAlert());
  }

  const issueComment = (): DecodedSentryWebhook => {
    const comment = Schema.decodeUnknownOption(CommentWebhook)(body);
    if (Option.isNone(comment) || comment.value.action !== "created") {
      return { route: "drop", reason: "not_a_new_comment" };
    }
    if (!watched.slugs.has(comment.value.data.project_slug)) {
      return { route: "drop", reason: "unconfigured_project" };
    }
    return {
      route: "inbox",
      webhook: {
        kind: "issue_comment",
        deliveryId,
        issueId: String(comment.value.data.issue_id),
        projectSlug: comment.value.data.project_slug,
        commentBody: comment.value.data.comment,
        // A factory note ends in its command id. Never let our own stuck note
        // grant another budget, even if Sentry delivered it as a user comment.
        isBotAuthor:
          comment.value.actor?.type === "application" ||
          /\[[^\]\n]+:a\d+:note_\w+:\d+\]\s*$/u.test(
            comment.value.data.comment
          ),
      },
    };
  };

  if (resource === "comment") {
    return issueComment();
  }

  if (resource !== "issue") {
    return { route: "drop", reason: `unhandled_resource:${resource}` };
  }

  const decoded = Schema.decodeUnknownOption(IssueWebhook)(body);
  if (Option.isNone(decoded)) {
    return { route: "drop", reason: "unrecognized_issue_webhook" };
  }
  const { action, data } = decoded.value;
  const { issue } = data;
  if (!watched.slugs.has(issue.project.slug)) {
    return { route: "drop", reason: "unconfigured_project" };
  }
  const common = {
    deliveryId,
    ticketKey: asTicketKey(issue.shortId),
    projectSlug: issue.project.slug,
  };
  const issueUrl = issue.permalink ?? issue.web_url ?? "";

  switch (action) {
    case "created": {
      return {
        route: "ticket",
        webhook: {
          kind: "issue_created",
          ...common,
          issueUrl,
          title: issue.title,
          ...(issue.assignedTo?.type === "team" &&
          hasText(issue.assignedTo.name)
            ? { assigneeTeam: issue.assignedTo.name }
            : {}),
        },
      };
    }
    case "assigned": {
      if (
        issue.assignedTo?.type !== "team" ||
        !hasText(issue.assignedTo.name)
      ) {
        return { route: "drop", reason: "assigned_to_other" };
      }
      return {
        route: "ticket",
        webhook: {
          kind: "issue_assigned",
          ...common,
          assigneeTeam: issue.assignedTo.name,
          issueUrl,
          title: issue.title,
        },
      };
    }
    case "resolved": {
      return {
        route: "ticket",
        webhook: { kind: "issue_resolved", ...common },
      };
    }
    case "ignored": {
      return { route: "ticket", webhook: { kind: "issue_ignored", ...common } };
    }
    case "unresolved": {
      return {
        route: "ticket",
        webhook: {
          kind: "issue_reopened",
          ...common,
          regressed: issue.substatus === "regressed",
          // sentry-manual: operator-evidence
          eventNotBefore: nonEmpty(issue.lastSeen),
          // sentry-manual-end
        },
      };
    }
    default: {
      return { route: "drop", reason: `unhandled_issue_action:${action}` };
    }
  }
};
