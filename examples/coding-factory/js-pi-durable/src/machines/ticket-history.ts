// The journal stores the inputs that changed the controller, never instructions to
// repeat an external call. Replay uses exactly the same pure functions as live work.
import type { CommandId, DeliveryId } from "../core/factory-types.ts";
import {
  applyCommandResult,
  markCommandsDispatched,
  receiveTicketEvent,
} from "./ticket-machine.ts";
import type {
  CommandExecutionResult,
  TicketControllerStepResult,
  TicketEvent,
  TicketRecord,
} from "./ticket-machine.ts";

type Decision =
  | {
      readonly kind: "delivery";
      readonly event: TicketEvent;
      readonly deliveryId: DeliveryId;
    }
  | {
      readonly kind: "result";
      readonly commandId: CommandId;
      readonly attempt: number;
      readonly result: CommandExecutionResult;
    };

export type TicketInput =
  | Decision
  | { readonly kind: "dispatch"; readonly commandId: CommandId };

export interface JournalEntry {
  readonly version: 1;
  readonly input: TicketInput;
}

export function decide(
  record: TicketRecord,
  input: Decision
): TicketControllerStepResult {
  return input.kind === "delivery"
    ? receiveTicketEvent(record, input.event, input.deliveryId)
    : applyCommandResult(record, input.commandId, input.attempt, input.result);
}

export function replay(
  record: TicketRecord,
  entry: JournalEntry
): TicketRecord {
  if (entry.version !== 1) {
    throw new Error("Unknown ticket history version");
  }
  const { input } = entry;
  if (input.kind === "dispatch") {
    return markCommandsDispatched(record, [input.commandId]);
  }
  const step = decide(record, input);
  if (!step.applied) {
    throw new Error("Ticket history no longer reproduces an accepted decision");
  }
  return step.record;
}
