import type { CapacityObject } from "./capacity-object.ts";
import type { IssueInboxObject } from "./issue-inbox-object.ts";
import type { TicketObject } from "./ticket-object.ts";

/** The bindings `alchemy.run.ts` gives the factory Worker and its Durable Objects. */
export interface FactoryWorkerEnv {
  readonly TICKET: DurableObjectNamespace<TicketObject>;
  readonly CAPACITY: DurableObjectNamespace<CapacityObject>;
  readonly INBOX: DurableObjectNamespace<IssueInboxObject>;
  readonly ASSETS: Fetcher;
  readonly SENTRY_DSN?: string;
  /** The internal integration's client secret, which signs its webhooks. */
  readonly SENTRY_WEBHOOK_SECRET?: string;
  /** The internal integration's token, copied once from Sentry's UI (it can't be read by API). */
  readonly SENTRY_INTERNAL_TOKEN?: string;
  readonly SENTRY_API_BASE_URL?: string;
  /** JSON `{ "<project id>": "<project slug>" }` of the projects whose issues this stage takes. */
  readonly FACTORY_PROJECTS: string;
  /** The Sentry team that hands an issue to the factory when assigned. */
  readonly FACTORY_TEAM_SLUG: string;
  readonly FACTORY_STAGE: string;
  readonly GITHUB_APP_ID?: string;
}
