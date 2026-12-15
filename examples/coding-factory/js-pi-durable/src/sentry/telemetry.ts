// The factory's own telemetry beyond the baseline (PRD section 7.3). Every Sentry call the
// factory makes outside the baseline wrap lives here, so the eval fixture's strip script can
// replace this file with no-ops.
import * as Sentry from "@sentry/cloudflare"; // sentry-manual: transition-logs

/** What every span, log and metric about a ticket carries (PRD section 14, `ticket-attributes`). */
export interface TicketAttributes {
  readonly ticketKey: string;
  readonly attempt: number;
  readonly state: string;
  readonly spendMicros: number;
  readonly loop?: string;
  readonly repo?: string;
  readonly deliveryId?: string;
}

function attributes(ticket: TicketAttributes): Record<string, string | number> {
  return {
    "factory.ticket_key": ticket.ticketKey,
    "factory.attempt": ticket.attempt,
    "factory.ticket_state": ticket.state,
    "factory.ticket_spend": ticket.spendMicros / 1_000_000,
    ...(ticket.loop ? { "factory.loop": ticket.loop } : {}),
    ...(ticket.repo ? { "factory.repo": ticket.repo } : {}),
    ...(ticket.deliveryId
      ? { "factory.trigger_delivery_id": ticket.deliveryId }
      : {}),
  };
}

/** Puts the webhook's delivery id on the request's root span, so agent runs can be traced back to it (PRD 6.7). */
export function markDelivery(deliveryId: string, resource: string): void {
  // sentry-manual: ticket-attributes
  const span = Sentry.getActiveSpan();
  const root = span ? Sentry.getRootSpan(span) : undefined;
  root?.setAttributes({
    "factory.delivery_id": deliveryId,
    "factory.webhook_resource": resource,
  });
}

export function markNote(commandId: string): void {
  Sentry.getActiveSpan()?.setAttribute("factory.command_id", commandId); // sentry-manual: ticket-attributes
}

/** Tags the current span with where the ticket is. */
export function markTicket(ticket: TicketAttributes): void {
  Sentry.getActiveSpan()?.setAttributes(attributes(ticket)); // sentry-manual: ticket-attributes
}

/** One log line and one count per ticket transition (PRD 7.3). */
export function recordTransition(
  ticket: TicketAttributes,
  from: string,
  reason: string
): void {
  markTicket(ticket);
  // sentry-manual: transition-logs
  Sentry.logger.info(
    Sentry.logger
      .fmt`ticket ${ticket.ticketKey} ${from} -> ${ticket.state} (${reason})`,
    {
      ...attributes(ticket),
      "gen_ai.conversation.id": ticket.ticketKey,
      "factory.from_state": from,
      "factory.reason": reason,
    }
  );
  Sentry.metrics.count("factory.ticket_transition", 1, {
    attributes: {
      from,
      to: ticket.state,
      ...(ticket.loop ? { loop: ticket.loop } : {}),
    },
  });
}

/** A webhook or command result the factory chose not to act on, with why. */
export function recordDrop(
  what: string,
  reason: string,
  extra: Record<string, string> = {}
): void {
  // sentry-manual: transition-logs
  Sentry.logger.info(Sentry.logger.fmt`dropped ${what}: ${reason}`, {
    "factory.dropped": what,
    "factory.reason": reason,
    ...extra,
    ...(extra["factory.ticket_key"]
      ? { "gen_ai.conversation.id": extra["factory.ticket_key"] }
      : {}),
  });
}

/**
 * A command that needs a person (an expired credential, no access) moved a ticket to `stuck`.
 * The error goes to the factory's own project, which doesn't depend on the failing credential
 * (PRD 6.1). `stuck` itself is an outcome, not an error; this is sent only for "needs you".
 */
export function reportNeedsYou(ticketKey: string, reason: string): void {
  // sentry-manual: needs-you-error
  Sentry.captureException(new FactoryNeedsYouError(reason), {
    tags: { "factory.ticket_key": ticketKey },
    fingerprint: [
      "factory-needs-you",
      reason.replace(/[0-9a-f]{8,}|\d+/g, "N"),
    ],
  });
}

class FactoryNeedsYouError extends Error {
  override name = "FactoryNeedsYouError";
}

/** Capacity's daily rollover, as a cron check-in, so a silent stop raises an issue (PRD 7.3). */
export function withRolloverMonitor<T>(run: () => Promise<T>): Promise<T> {
  // sentry-manual: capacity-rollover-monitor
  return Sentry.withMonitor("factory-capacity-rollover", run, {
    schedule: { type: "crontab", value: "0 0 * * *" },
    checkinMargin: 30,
    maxRuntime: 5,
    timezone: "UTC",
  });
}
