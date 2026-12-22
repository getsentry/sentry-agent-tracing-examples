// One inbox per incident identifier or numeric issue id. Its alarm finds the short
// ID and forwards the delivery. The Worker can acknowledge a signed webhook after
// a durable write, even when the Sentry API is temporarily unavailable.
import { DurableObject } from "cloudflare:workers";

import { SentryApiError } from "../adapters/sentry-api.ts";
import { HANDOFF_ALERT_PREFIX, inboxId } from "../adapters/sentry-webhooks.ts";
import type { IssueIdWebhook } from "../adapters/sentry-webhooks.ts";
import { asTicketKey } from "../core/factory-types.ts";
import { inOrder } from "../core/sequence.ts";
import { hasText } from "../core/text.ts";
import type { SourceWebhook } from "../seams/ticket-source.ts";
import { recordDrop, reportNeedsYou } from "../sentry/telemetry.ts";
import {
  configuredStage,
  factoryConfig,
  loopOfProject,
  sentryApiOf,
  watchedProjectsOf,
} from "./stage.ts";
import type { FactoryWorkerEnv } from "./worker-env.ts";

const PENDING_KEY = "pending";
const SEEN_KEY = "seen";
const ISSUE_KEY = "issue";
const MAX_SEEN = 200;

interface PendingDelivery {
  readonly webhook: IssueIdWebhook;
  readonly tries: number;
  /** Set once a "needs you" failure was reported, so it is reported once per delivery. */
  readonly reportedNeedsYou?: boolean;
}

// sentry-manual: transition-logs
const reference = (webhook: IssueIdWebhook): Record<string, string> =>
  webhook.kind === "metric_alert"
    ? { "factory.incident_identifier": webhook.incidentIdentifier }
    : { "factory.issue_id": webhook.issueId };

interface IssueRef {
  readonly projectSlug: string;
  readonly shortId: string;
  readonly title: string;
  readonly url: string;
  readonly status: "unresolved" | "resolved" | "ignored";
}

export class IssueInboxObject extends DurableObject<FactoryWorkerEnv> {
  /** Saves the webhook and the alarm that forwards it. A repeated delivery is dropped. */
  async receive(
    webhook: IssueIdWebhook
  ): Promise<{ readonly accepted: boolean }> {
    let accepted = false;
    await this.ctx.storage.transaction(async (txn) => {
      const seen = (await txn.get<string[]>(SEEN_KEY)) ?? [];
      if (seen.includes(webhook.deliveryId)) {
        return;
      }
      const pending = (await txn.get<PendingDelivery[]>(PENDING_KEY)) ?? [];
      await txn.put(SEEN_KEY, [...seen, webhook.deliveryId].slice(-MAX_SEEN));
      await txn.put(PENDING_KEY, [...pending, { webhook, tries: 0 }]);
      await txn.setAlarm(Date.now());
      accepted = true;
    });
    if (!accepted) {
      recordDrop(
        `sentry ${webhook.kind}`,
        "duplicate_delivery",
        reference(webhook)
      );
    }
    return { accepted };
  }

  override async alarm(): Promise<void> {
    const pending =
      (await this.ctx.storage.get<PendingDelivery[]>(PENDING_KEY)) ?? [];
    const failed: PendingDelivery[] = [];
    const forward = async (delivery: PendingDelivery) => {
      const { webhook } = delivery;
      // The project may have left the stage's config while this waited.
      const watched = watchedProjectsOf(this.env);
      if (
        !watched.slugs.has(webhook.projectSlug) ||
        (webhook.kind !== "issue_comment" &&
          !watched.alerts.has(webhook.projectSlug))
      ) {
        recordDrop(
          `sentry ${webhook.kind}`,
          "unconfigured_project",
          reference(webhook)
        );
        return null;
      }
      try {
        // An alert may have waited here while the issue was resolved, so read its status fresh.
        const issue = await this.#issue(webhook);
        if (issue.projectSlug !== webhook.projectSlug) {
          recordDrop(
            `sentry ${webhook.kind}`,
            "project_mismatch",
            reference(webhook)
          );
          return null;
        }
        if (webhook.kind !== "issue_comment" && issue.status !== "unresolved") {
          recordDrop(
            `sentry ${webhook.kind}`,
            `issue_${issue.status}`,
            reference(webhook)
          );
          return null;
        }
        await this.env.TICKET.getByName(issue.shortId).receive(
          toTicketWebhook(webhook, issue)
        );
      } catch (error) {
        const failureReason = () => {
          if (error instanceof SentryApiError) {
            return error.reason;
          }
          if (error instanceof Error) {
            return error.message;
          }
          return String(error);
        };
        const reason = failureReason();
        recordDrop(
          `sentry ${webhook.kind} (try ${delivery.tries + 1})`,
          `forward failed: ${reason}`,
          reference(webhook)
        );
        const needsYou =
          error instanceof SentryApiError && error.retry === "needs_you";
        if (needsYou && delivery.reportedNeedsYou !== true) {
          reportNeedsYou(`inbox ${inboxId(webhook)}`, reason);
        }
        return {
          ...delivery,
          tries: delivery.tries + 1,
          reportedNeedsYou: delivery.reportedNeedsYou === true || needsYou,
        };
      }

      return null;
    };
    for await (const retry of inOrder(pending, forward)) {
      if (retry) {
        failed.push(retry);
      }
    }
    await this.ctx.storage.transaction(async (txn) => {
      // Deliveries saved while this alarm ran are kept for the next one.
      const current = (await txn.get<PendingDelivery[]>(PENDING_KEY)) ?? [];
      const handled = new Set(
        pending.map((delivery) => delivery.webhook.deliveryId)
      );
      const next = [
        ...failed,
        ...current.filter(
          (delivery) => !handled.has(delivery.webhook.deliveryId)
        ),
      ];
      await txn.put(PENDING_KEY, next);
      if (next.length === 0) {
        await txn.deleteAlarm();
      } else {
        // 10 s, 20 s, … up to an hour: an expired token waits for a person, not for a retry.
        const tries = Math.max(...next.map((delivery) => delivery.tries));
        await txn.setAlarm(
          Date.now() + Math.min(3_600_000, 10_000 * 2 ** Math.max(0, tries - 1))
        );
      }
    });
  }

  async #issue(webhook: IssueIdWebhook): Promise<IssueRef> {
    const cached = await this.ctx.storage.get<IssueRef>(ISSUE_KEY);
    if (hasText(cached?.projectSlug) && webhook.kind === "issue_comment") {
      return cached;
    }
    const api = sentryApiOf(await configuredStage(this.env));
    const id =
      webhook.kind === "metric_alert"
        ? await api.issueIdForIncident(webhook.incidentIdentifier)
        : webhook.issueId;
    const { shortId, title, url, status, projectSlug } = await api.getIssue(id);
    const ref = { shortId, title, url, status, projectSlug };
    await this.ctx.storage.put(ISSUE_KEY, ref);
    return ref;
  }
}

const toTicketWebhook = (
  webhook: IssueIdWebhook,
  issue: IssueRef
): SourceWebhook => {
  const common = {
    deliveryId: webhook.deliveryId,
    ticketKey: asTicketKey(issue.shortId),
    projectSlug: webhook.projectSlug,
  };
  if (webhook.kind === "issue_comment") {
    return {
      kind: "issue_comment",
      ...common,
      commentBody: webhook.commentBody,
      isBotAuthor: webhook.isBotAuthor,
    };
  }
  const loop = loopOfProject(webhook.projectSlug);
  const source = hasText(loop) ? factoryConfig.loops[loop]?.source : undefined;
  const configured =
    webhook.kind === "metric_alert"
      ? source?.kind === "sentry" &&
        source.takeIssuesFrom.includes(webhook.ruleName)
      : webhook.ruleName.startsWith(HANDOFF_ALERT_PREFIX);
  return {
    kind: "handed_off",
    ...common,
    handedOffBy: webhook.ruleName,
    eventNotBefore:
      webhook.kind === "event_alert" ? webhook.eventNotBefore : undefined,
    // An alert someone else pointed at the factory by hand (PRD 7.2): accepted, and logged as such.
    routedOutsideConfig: !configured,
    issueUrl: issue.url,
    title: issue.title,
  };
};
