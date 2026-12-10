// The ticket sources this Worker runs. Adding one (Linear, GitHub Issues) means adding it here.
import type { TicketKey } from "../core/factory-types.ts";
import { sourceNameOfTicketKey, type TicketSource } from "../seams/ticket-source.ts";
import { SentryTicketSource } from "./sentry-source.ts";
import type { FactoryWorkerEnv } from "./worker-env.ts";

export function ticketSourceNamed(env: FactoryWorkerEnv, name: string): TicketSource | undefined {
  return name === "sentry" ? new SentryTicketSource(env) : undefined;
}

/** The source a ticket came from, from its key's prefix. */
export function ticketSourceOf(env: FactoryWorkerEnv, ticketKey: TicketKey): TicketSource {
  const name = sourceNameOfTicketKey(ticketKey);
  const source = ticketSourceNamed(env, name);
  if (!source) {
    throw new Error(`No ticket source "${name}" for ticket ${ticketKey}`);
  }
  return source;
}
