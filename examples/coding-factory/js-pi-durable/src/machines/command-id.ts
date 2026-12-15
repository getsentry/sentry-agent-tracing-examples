import { asCapacityRequestId, asCommandId } from "../core/factory-types.ts";
import type {
  CapacityRequestId,
  CommandId,
  FactoryStage,
  TicketKey,
} from "../core/factory-types.ts";

/** Formats a deterministic idempotent command id: "<ticketKey>:a<attempt>:<name>:<round>". */
export function formatTicketCommandId(
  ticketKey: TicketKey,
  attempt: number,
  name: string,
  round: number
): CommandId {
  if (!Number.isSafeInteger(attempt) || attempt < 0) {
    throw new Error(`Invalid attempt number for command id: ${attempt}`);
  }
  if (!Number.isSafeInteger(round) || round < 0) {
    throw new Error(`Invalid round number for command id: ${round}`);
  }
  const trimmedName = name.trim();
  if (trimmedName.length === 0) {
    throw new Error(
      "Invalid command name for command id: expected non-empty string"
    );
  }
  return asCommandId(`${ticketKey}:a${attempt}:${trimmedName}:${round}`);
}

/** Formats a deterministic Capacity request id scoped to ticket, attempt, kind, and sequence. */
export function formatCapacityRequestId(
  ticketKey: TicketKey,
  attempt: number,
  kind: "triage" | "slot_and_spend" | "spend" | "slot",
  sequence: number
): CapacityRequestId {
  if (!Number.isSafeInteger(attempt) || attempt < 0) {
    throw new Error(
      `Invalid attempt number for capacity request id: ${attempt}`
    );
  }
  if (!Number.isSafeInteger(sequence) || sequence < 0) {
    throw new Error(
      `Invalid sequence number for capacity request id: ${sequence}`
    );
  }
  return asCapacityRequestId(
    `${ticketKey}:a${attempt}:capacity_${kind}:${sequence}`
  );
}

/** Formats a deterministic money-settlement command id for Capacity acknowledgements. */
export function formatMoneyCommandId(
  targetId: string,
  action: "settle" | "release" | "collect" | "cancel" | "release_slot"
): CommandId {
  return asCommandId(`${targetId}:${action}`);
}

/** Maps a ticket key and stage to its git branch name, keeping a source namespace as a path component. */
export function ticketKeyToBranchName(
  stage: FactoryStage,
  ticketKey: TicketKey
): string {
  const safeKey = ticketKey.replace(":", "/");
  if (stage === "prod") {
    return `factory/${safeKey}`;
  }
  return `factory-preview/${stage}/${safeKey}`;
}

const PROD_BRANCH_PATTERN = /^factory\/((?:[a-z][a-z0-9-]*\/)?[\w-]+)$/;
const PREVIEW_BRANCH_PATTERN =
  /^factory-preview\/(pr-\d+)\/((?:[a-z][a-z0-9-]*\/)?[\w-]+)$/;

/** Extracts the target stage and original ticket key from a factory branch name, or null if unrelated. */
export function parseFactoryBranchName(
  branch: string
): { readonly stage: FactoryStage; readonly branchKey: string } | null {
  const prodMatch = PROD_BRANCH_PATTERN.exec(branch);
  if (prodMatch && prodMatch[1]) {
    return { stage: "prod", branchKey: prodMatch[1].replace("/", ":") };
  }
  const previewMatch = PREVIEW_BRANCH_PATTERN.exec(branch);
  if (previewMatch && previewMatch[1] && previewMatch[2]) {
    const prNumber = Number(previewMatch[1].slice(3));
    return {
      stage: `pr-${prNumber}`,
      branchKey: previewMatch[2].replace("/", ":"),
    };
  }
  return null;
}
