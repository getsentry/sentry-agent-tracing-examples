import type { AgentProto } from "./agent-proto.ts";
import type { SandboxProto } from "./sandbox-proto.ts";
import type { TicketProto } from "./ticket-proto.ts";

/** The bindings `alchemy.run.ts` gives the prototype Worker. */
export interface ProtoEnv {
  readonly TICKET: DurableObjectNamespace<TicketProto>;
  readonly AGENT: DurableObjectNamespace<AgentProto>;
  readonly SANDBOX: DurableObjectNamespace<SandboxProto>;
  readonly ASSETS: Fetcher;
  readonly SENTRY_DSN: string;
  readonly OPENROUTER_API_KEY: string;
  readonly MODEL_BASE_URL: string;
  readonly FACTORY_STAGE: string;
  readonly PROTO_TOKEN: string;
  readonly SENTRY_WEBHOOK_SECRET: string;
}
