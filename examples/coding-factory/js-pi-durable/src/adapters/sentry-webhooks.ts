// Decodes Sentry internal-integration webhooks into what intake needs (PRD section 6.3).
// Shapes checked against real deliveries recorded on 2026-12-10 (fixtures/).
import * as Schema from "effect/Schema";
import { asDeliveryId, asTicketKey, type DeliveryId } from "../core/factory-types.ts";
import type { VerifiedSourceWebhook } from "../seams/ticket-source.ts";

/** The name every hand-off alert the factory creates starts with (alchemy.run.ts). */
export const HANDOFF_ALERT_PREFIX = "factory: hand-off";

/**
 * A webhook that names its issue only by numeric id: the hand-off alert and issue comments.
 * The issue inbox looks up the short ID (the ticket key) before handing it to the ticket.
 */
export type IssueIdWebhook =
  | {
      readonly kind: "event_alert";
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
  | { readonly route: "ticket"; readonly webhook: Exclude<VerifiedSourceWebhook, { kind: "event_alert" | "issue_comment" }> }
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
  project: IssueProject,
  assignedTo: Schema.optional(
    Schema.NullOr(Schema.Struct({ type: Schema.String, id: Schema.optional(Schema.String), name: Schema.optional(Schema.String) })),
  ),
});

const IssueWebhook = Schema.Struct({ action: Schema.String, data: Schema.Struct({ issue: Issue }) });

const EventAlertWebhook = Schema.Struct({
  action: Schema.String,
  data: Schema.Struct({
    triggered_rule: Schema.String,
    event: Schema.Struct({ issue_id: Schema.String, project: Schema.Number }),
  }),
});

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
  readonly slugById: Readonly<Record<string, string>>;
}

/**
 * Turns one verified delivery into a ticket webhook. Internal integrations receive issues from
 * every project in the org, so anything outside `watched` is dropped here.
 */
export function decodeSentryWebhook(
  resource: string,
  requestId: string,
  body: unknown,
  watched: WatchedProjects,
): DecodedSentryWebhook {
  const deliveryId = asDeliveryId(requestId);

  if (resource === "event_alert") {
    const alert = Schema.decodeUnknownOption(EventAlertWebhook)(body);
    if (alert._tag === "None" || alert.value.action !== "triggered") {
      return { route: "drop", reason: "unrecognized_event_alert" };
    }
    const projectSlug = watched.slugById[String(alert.value.data.event.project)];
    if (!projectSlug) {
      return { route: "drop", reason: "unconfigured_project" };
    }
    return {
      route: "inbox",
      webhook: {
        kind: "event_alert",
        deliveryId,
        issueId: alert.value.data.event.issue_id,
        projectSlug,
        ruleName: alert.value.data.triggered_rule,
      },
    };
  }

  if (resource === "comment") {
    const comment = Schema.decodeUnknownOption(CommentWebhook)(body);
    if (comment._tag === "None" || comment.value.action !== "created") {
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
        // The factory's own notes are posted by the integration, an "application" actor.
        isBotAuthor: comment.value.actor?.type === "application",
      },
    };
  }

  if (resource !== "issue") {
    return { route: "drop", reason: `unhandled_resource:${resource}` };
  }

  const decoded = Schema.decodeUnknownOption(IssueWebhook)(body);
  if (decoded._tag === "None") {
    return { route: "drop", reason: "unrecognized_issue_webhook" };
  }
  const { action, data } = decoded.value;
  const issue = data.issue;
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
    case "created":
      return {
        route: "ticket",
        webhook: {
          kind: "issue_created",
          ...common,
          issueUrl,
          title: issue.title,
          ...(issue.assignedTo?.type === "team" && issue.assignedTo.name
            ? { assigneeTeam: issue.assignedTo.name }
            : {}),
        },
      };
    case "assigned":
      if (issue.assignedTo?.type !== "team" || !issue.assignedTo.name) {
        return { route: "drop", reason: "assigned_to_other" };
      }
      return {
        route: "ticket",
        webhook: { kind: "issue_assigned", ...common, assigneeTeam: issue.assignedTo.name, issueUrl, title: issue.title },
      };
    case "resolved":
      return { route: "ticket", webhook: { kind: "issue_resolved", ...common } };
    case "ignored":
      return { route: "ticket", webhook: { kind: "issue_ignored", ...common } };
    case "unresolved":
      return {
        route: "ticket",
        webhook: { kind: "issue_unresolved", ...common, regressed: issue.substatus === "regressed" },
      };
    default:
      return { route: "drop", reason: `unhandled_issue_action:${action}` };
  }
}

/** Sentry signs each delivery with HMAC-SHA256 of the raw body under the integration's client secret. */
export async function validSentrySignature(body: string, signature: string, secret: string): Promise<boolean> {
  if (!/^[0-9a-f]{64}$/.test(signature) || secret.length === 0) {
    return false;
  }
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)));
  const expected = new TextEncoder().encode([...mac].map((b) => b.toString(16).padStart(2, "0")).join(""));
  const given = new TextEncoder().encode(signature);
  return expected.byteLength === given.byteLength && timingSafeEqual(expected, given);
}

function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  // workerd has crypto.subtle.timingSafeEqual; Node (the tests) does not.
  const subtle = crypto.subtle as SubtleCrypto & { timingSafeEqual?: (a: Uint8Array, b: Uint8Array) => boolean };
  if (subtle.timingSafeEqual) {
    return subtle.timingSafeEqual(a, b);
  }
  let diff = 0;
  for (let i = 0; i < a.byteLength; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}
