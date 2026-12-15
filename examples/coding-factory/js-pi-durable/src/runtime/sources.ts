import type { TicketKey } from "../core/factory-types.ts";
import { hasText } from "../core/text.ts";
import { sourceNameOfTicketKey } from "../seams/ticket-source.ts";
import type { TicketSource } from "../seams/ticket-source.ts";
import { SentryTicketSource } from "./sentry-source.ts";
import { extensionContext, factoryConfig } from "./stage.ts";
import type { FactoryWorkerEnv } from "./worker-env.ts";

export const ticketSourceNamed = (
  env: FactoryWorkerEnv,
  name: string
): TicketSource | undefined => {
  if (name === "sentry") {
    return new SentryTicketSource(env);
  }
  for (const { source } of Object.values(factoryConfig.loops)) {
    if (source.kind !== "custom" || source.name !== name) {
      continue;
    }
    const adapter = source.connect(extensionContext(env));
    return {
      name,
      projects: source.projects,
      async receiveWebhook(request) {
        const delivery = await adapter.decode(request);
        if (delivery instanceof Response) {
          return delivery;
        }
        const [prefix, key, ...rest] = delivery.ticketKey.split(":");
        if (
          delivery.ticketKey.length > 256 ||
          prefix !== name ||
          !hasText(key) ||
          !/^[A-Za-z0-9_-]+$/u.test(key) ||
          rest.length
        ) {
          return new Response("Invalid source ticket key", { status: 400 });
        }
        if (source.projects.includes(delivery.projectSlug)) {
          await env.TICKET.getByName(delivery.ticketKey).receive(delivery);
        }
        return new Response();
      },
      readIssue: (key) => adapter.readIssue(key),
      gatherEvidence: (key) => adapter.gatherEvidence(key),
      claimIssue: (input) => adapter.claimIssue(input),
      postNote: (input) => adapter.postNote(input),
    };
  }
  return undefined;
};

export const ticketSourceOf = (
  env: FactoryWorkerEnv,
  ticketKey: TicketKey
): TicketSource => {
  const name = sourceNameOfTicketKey(ticketKey);
  const source = ticketSourceNamed(env, name);
  if (!source) {
    throw new Error(`No ticket source "${name}" for ticket ${ticketKey}`);
  }
  return source;
};
