// Part of the Sentry ticket source (sentry-source.ts). One inbox per Sentry issue id, for the webhooks that name an issue only by its numeric id:
// the hand-off alert (`event_alert`) and issue comments. The inbox saves the webhook before
// the Worker answers Sentry, then its alarm reads the issue's short ID (the ticket key) and
// hands the webhook to that ticket. Reading the issue inside the request would put a Sentry
// API call between the delivery and the answer Sentry waits for.
import { DurableObject } from "cloudflare:workers";
import { SentryApiError } from "../adapters/sentry-api.ts";
import { HANDOFF_ALERT_PREFIX, type IssueIdWebhook } from "../adapters/sentry-webhooks.ts";
import { asTicketKey } from "../core/factory-types.ts";
import type { SourceWebhook } from "../seams/ticket-source.ts";
import { recordDrop, reportNeedsYou } from "../sentry/telemetry.ts";
import { configuredStage, sentryApiOf, watchedProjectsOf } from "./stage.ts";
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

interface IssueRef {
  readonly shortId: string;
  readonly title: string;
  readonly url: string;
  readonly status: "unresolved" | "resolved" | "ignored";
}

export class IssueInboxObject extends DurableObject<FactoryWorkerEnv> {
  /** Saves the webhook and the alarm that forwards it. A repeated delivery is dropped. */
  async receive(webhook: IssueIdWebhook): Promise<{ readonly accepted: boolean }> {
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
      recordDrop(`sentry ${webhook.kind}`, "duplicate_delivery", { "factory.issue_id": webhook.issueId });
    }
    return { accepted };
  }

  override async alarm(): Promise<void> {
    const pending = (await this.ctx.storage.get<PendingDelivery[]>(PENDING_KEY)) ?? [];
    const failed: PendingDelivery[] = [];
    for (const delivery of pending) {
      const { webhook } = delivery;
      // The project may have left the stage's config while this waited.
      if (!watchedProjectsOf(this.env).slugs.has(webhook.projectSlug)) {
        recordDrop(`sentry ${webhook.kind}`, "unconfigured_project", { "factory.issue_id": webhook.issueId });
        continue;
      }
      try {
        // An alert may have waited here while the issue was resolved, so read its status fresh.
        const issue = await this.#issue(webhook.issueId, { fresh: webhook.kind === "event_alert" });
        if (webhook.kind === "event_alert" && issue.status !== "unresolved") {
          recordDrop(`sentry ${webhook.kind}`, `issue_${issue.status}`, { "factory.issue_id": webhook.issueId });
          continue;
        }
        await this.env.TICKET.getByName(issue.shortId).receive(toTicketWebhook(webhook, issue));
      } catch (error) {
        const reason = error instanceof SentryApiError ? error.reason : error instanceof Error ? error.message : String(error);
        recordDrop(`sentry ${webhook.kind} (try ${delivery.tries + 1})`, `forward failed: ${reason}`, {
          "factory.issue_id": webhook.issueId,
        });
        const needsYou = error instanceof SentryApiError && error.retry === "needs_you";
        if (needsYou && !delivery.reportedNeedsYou) {
          reportNeedsYou(`issue ${webhook.issueId}`, reason);
        }
        failed.push({ ...delivery, tries: delivery.tries + 1, reportedNeedsYou: delivery.reportedNeedsYou || needsYou });
      }
    }
    await this.ctx.storage.transaction(async (txn) => {
      // Deliveries saved while this alarm ran are kept for the next one.
      const current = (await txn.get<PendingDelivery[]>(PENDING_KEY)) ?? [];
      const handled = new Set(pending.map((delivery) => delivery.webhook.deliveryId));
      const next = [...failed, ...current.filter((delivery) => !handled.has(delivery.webhook.deliveryId))];
      await txn.put(PENDING_KEY, next);
      if (next.length === 0) {
        await txn.deleteAlarm();
      } else {
        // 10 s, 20 s, … up to an hour: an expired token waits for a person, not for a retry.
        const tries = Math.max(...next.map((delivery) => delivery.tries));
        await txn.setAlarm(Date.now() + Math.min(3_600_000, 10_000 * 2 ** Math.max(0, tries - 1)));
      }
    });
  }

  async #issue(issueId: string, options: { readonly fresh: boolean }): Promise<IssueRef> {
    const cached = await this.ctx.storage.get<IssueRef>(ISSUE_KEY);
    if (cached && !options.fresh) {
      return cached;
    }
    const issue = await sentryApiOf(await configuredStage(this.env)).getIssue(issueId);
    const ref = { shortId: issue.shortId, title: issue.title, url: issue.url, status: issue.status };
    await this.ctx.storage.put(ISSUE_KEY, ref);
    return ref;
  }
}

function toTicketWebhook(webhook: IssueIdWebhook, issue: IssueRef): SourceWebhook {
  const common = {
    deliveryId: webhook.deliveryId,
    ticketKey: asTicketKey(issue.shortId),
    projectSlug: webhook.projectSlug,
  };
  if (webhook.kind === "issue_comment") {
    return { kind: "issue_comment", ...common, commentBody: webhook.commentBody, isBotAuthor: webhook.isBotAuthor };
  }
  return {
    kind: "handed_off",
    ...common,
    handedOffBy: webhook.ruleName,
    // An alert someone else pointed at the factory by hand (PRD 7.2): accepted, and logged as such.
    routedOutsideConfig: !webhook.ruleName.startsWith(HANDOFF_ALERT_PREFIX),
    issueUrl: issue.url,
    title: issue.title,
  };
}
