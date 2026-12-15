import type { FinishedRun, RunInput } from "../agents/run.ts";
import type {
  AgentResultByRole,
  AgentRole,
  CommandId,
  UsdMicros,
} from "../core/factory-types.ts";

export type AgentRunState<R extends AgentRole> = {
  readonly run?: FinishedRun;
} & (
  | { readonly status: "running" }
  | {
      readonly status: "done";
      readonly result: AgentResultByRole[R];
      readonly costMicros: UsdMicros;
    }
  | {
      readonly status: "failed";
      readonly reason: string;
      readonly costMicros: UsdMicros;
    }
);

/** Start or poll by command id. Keep the settled answer and cost available after a restart. */
export interface AgentSession<R extends AgentRole> {
  start: (input: RunInput) => Promise<AgentRunState<R>>;
  stop: (commandId: CommandId) => Promise<void>;
  collect: (
    commandId: CommandId
  ) => Promise<{ readonly finished: boolean; readonly costMicros: UsdMicros }>;
}

export type AgentRuntime = { readonly [R in AgentRole]: AgentSession<R> };
