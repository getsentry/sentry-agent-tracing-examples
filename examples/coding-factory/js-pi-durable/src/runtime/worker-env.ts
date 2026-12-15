import type { ModelEnv } from "../agents/models.ts";
import type {
  FixerAgent,
  ReviewerAgent,
  TriagerAgent,
} from "./agent-object.ts";
import type { CapacityObject } from "./capacity-object.ts";
import type { IssueInboxObject } from "./issue-inbox-object.ts";
import type { SandboxObject } from "./sandbox-object.ts";
import type { SetupObject } from "./setup-object.ts";
import type { TicketObject } from "./ticket-object.ts";

declare global {
  namespace Cloudflare {
    interface GlobalProps {
      mainModule: typeof import("../worker.ts");
    }
  }
}

/** The bindings `alchemy.run.ts` gives the factory Worker and its Durable Objects. */
export interface FactoryWorkerEnv extends ModelEnv {
  readonly [key: `FACTORY_EXT_${string}`]: string | undefined;
  readonly SETUP: DurableObjectNamespace<SetupObject>;
  readonly FACTORY_ORIGIN: string;
  readonly FACTORY_OPERATOR_ID?: string;
  readonly FACTORY_ENCRYPTION_KEY?: string;
  // sentry-manual: factory-sign-in
  readonly SENTRY_OAUTH_CLIENT_ID?: string;
  readonly SENTRY_OAUTH_CLIENT_SECRET?: string;
  readonly SENTRY_INTEGRATION_SLUG: string;
  // sentry-manual-end
  readonly TICKET: DurableObjectNamespace<TicketObject>;
  readonly CAPACITY: DurableObjectNamespace<CapacityObject>;
  readonly INBOX: DurableObjectNamespace<IssueInboxObject>;
  readonly TRIAGER: DurableObjectNamespace<TriagerAgent>;
  readonly FIXER: DurableObjectNamespace<FixerAgent>;
  readonly REVIEWER: DurableObjectNamespace<ReviewerAgent>;
  /** One per ticket key, with the ticket's Container. */
  readonly SANDBOX: DurableObjectNamespace<SandboxObject>;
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
  readonly GITHUB_API_BASE_URL?: string;
  readonly GITHUB_APP_ID?: string;
  /** The App's PEM private key. */
  readonly GITHUB_APP_PRIVATE_KEY?: string;
  /** Signs the repository webhooks Alchemy creates for this stage (infra/github.ts). */
  readonly GITHUB_WEBHOOK_SECRET?: string;
}
