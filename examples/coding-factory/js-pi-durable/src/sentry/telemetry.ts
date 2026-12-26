// The factory's own telemetry beyond the baseline (PRD section 7.3). Every Sentry call the
// factory makes outside the baseline wrap lives here, so the eval fixture's strip script can
// replace this file with no-ops.
// sentry-manual: transition-logs
import * as Sentry from "@sentry/cloudflare";
// sentry-manual-end

import { hasText } from "../core/text.ts";

/** What every span, log and metric about a ticket carries (PRD section 14, `ticket-attributes`). */
export interface TicketAttributes {
  readonly ticketKey: string;
  readonly attempt: number;
  readonly state: string;
  readonly spendMicros: number;
  readonly stage?: string;
  readonly loop?: string;
  readonly repo?: string;
  readonly deliveryId?: string;
}

const attributes = (
  ticket: TicketAttributes
): Record<string, string | number> => ({
  "factory.ticket_key": ticket.ticketKey,
  "factory.attempt": ticket.attempt,
  "factory.ticket_state": ticket.state,
  "factory.ticket_spend": ticket.spendMicros / 1_000_000,
  ...(hasText(ticket.stage) ? { "factory.stage": ticket.stage } : {}),
  ...(hasText(ticket.loop) ? { "factory.loop": ticket.loop } : {}),
  ...(hasText(ticket.repo) ? { "factory.repo": ticket.repo } : {}),
  ...(hasText(ticket.deliveryId)
    ? { "factory.trigger_delivery_id": ticket.deliveryId }
    : {}),
});

/** Puts the webhook's delivery id on the request's root span, so agent runs can be traced back to it (PRD 6.7). */
export const markDelivery = (deliveryId: string, resource: string): void => {
  // sentry-manual: ticket-attributes
  const span = Sentry.getActiveSpan();
  const root = span ? Sentry.getRootSpan(span) : undefined;
  root?.setAttributes({
    "factory.delivery_id": deliveryId,
    "factory.webhook_resource": resource,
  });
};

export const markNote = (commandId: string): void => {
  // sentry-manual: ticket-attributes
  Sentry.getActiveSpan()?.setAttribute("factory.command_id", commandId);
  // sentry-manual-end
};

/** Remembers the current span, so work that outlives its call can still run in the same trace. */
export const keepTrace = (): (<T>(work: () => T) => T) => {
  // sentry-manual: wake-up-in-run-trace
  const span = Sentry.getActiveSpan() ?? null;
  return (work) => Sentry.withActiveSpan(span, work);
  // sentry-manual-end
};

/** Tags the current span with where the ticket is. */
export const markTicket = (ticket: TicketAttributes): void => {
  // sentry-manual: ticket-attributes
  Sentry.getActiveSpan()?.setAttributes(attributes(ticket));
  // sentry-manual-end
};

/** One log line and one count per ticket transition (PRD 7.3). */
export const recordTransition = (
  ticket: TicketAttributes,
  from: string,
  reason: string,
  stopReason?: "budget_spent"
): void => {
  markTicket(ticket);
  // sentry-manual: transition-logs
  Sentry.logger.info(
    Sentry.logger
      .fmt`ticket ${ticket.ticketKey} ${from} -> ${ticket.state} (${reason})`,
    {
      ...attributes(ticket),
      "gen_ai.conversation.id": ticket.ticketKey,
      "factory.from_state": from,
      ...(stopReason ? { "factory.stop_reason": stopReason } : {}),
      "factory.reason": reason,
    }
  );
  Sentry.metrics.count("factory.ticket_transition", 1, {
    attributes: {
      from,
      to: ticket.state,
      ...(hasText(ticket.loop) ? { loop: ticket.loop } : {}),
    },
  });
};

/** A webhook or command result the factory chose not to act on, with why. */
export const recordDrop = (
  what: string,
  reason: string,
  extra: Record<string, string> = {}
): void => {
  // sentry-manual: transition-logs
  Sentry.logger.info(Sentry.logger.fmt`dropped ${what}: ${reason}`, {
    "factory.dropped": what,
    "factory.reason": reason,
    ...extra,
    ...(hasText(extra["factory.ticket_key"])
      ? { "gen_ai.conversation.id": extra["factory.ticket_key"] }
      : {}),
  });
};

class FactoryNeedsYouError extends Error {
  override name = "FactoryNeedsYouError";
}

/**
 * A command that needs a person (an expired credential, no access) moved a ticket to `stuck`.
 * The error goes to the factory's own project, which doesn't depend on the failing credential
 * (PRD 6.1). `stuck` itself is an outcome, not an error; this is sent only for "needs you".
 */
export const reportNeedsYou = (ticketKey: string, reason: string): void => {
  // sentry-manual: needs-you-error
  Sentry.captureException(new FactoryNeedsYouError(reason), {
    tags: { "factory.ticket_key": ticketKey },
    fingerprint: [
      "factory-needs-you",
      reason.replaceAll(/[0-9a-f]{8,}|\d+/gu, "N"),
    ],
  });
};

/** Capacity's daily rollover, as a cron check-in, so a silent stop raises an issue (PRD 7.3). */
export const withRolloverMonitor = <T>(run: () => Promise<T>): Promise<T> =>
  // sentry-manual: capacity-rollover-monitor
  Sentry.withMonitor("factory-capacity-rollover", run, {
    schedule: { type: "crontab", value: "0 0 * * *" },
    checkinMargin: 30,
    maxRuntime: 5,
    timezone: "UTC",
  });
