import type {
  AgentResultByRole,
  AgentRole,
  CommandId,
  DeliveryId,
  TicketKey,
  UsdMicros,
} from "../core/factory-types.ts";

/** Input passed to run or resume a single agent command in the ticket conversation. */
export interface RunAgentInput<R extends AgentRole> {
  readonly role: R;
  readonly ticketKey: TicketKey;
  readonly commandId: CommandId;
  readonly deliveryId: DeliveryId;
  readonly attempt: number;
  readonly round: number;
  readonly promptInput: Readonly<Record<string, unknown>>;
  readonly modelOverride?: string;
  readonly sandboxId?: string;
}

/** Structured outcome and accumulated cost returned when an agent command finishes or stops. */
export interface RunAgentOutput<R extends AgentRole> {
  readonly status: "completed" | "budget_spent" | "needs_you";
  readonly result?: AgentResultByRole[R];
  readonly costMicros: UsdMicros;
  readonly reason?: string;
}

/** Final cost status polled by Capacity collect commands after an agent run is retired. */
export interface CollectedRunCost {
  readonly commandId: CommandId;
  readonly finished: boolean;
  readonly costMicros: UsdMicros;
}

/** Seam interface for durable agent execution (default: pi-durable Agent Durable Objects). */
export interface AgentRuntime {
  readonly name: string;
  runAgent<R extends AgentRole>(input: RunAgentInput<R>): Promise<RunAgentOutput<R>>;
  stopAgent(commandId: CommandId): Promise<void>;
  collectRunCost(commandId: CommandId): Promise<CollectedRunCost>;
}
