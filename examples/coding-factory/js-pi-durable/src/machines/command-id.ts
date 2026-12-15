import { asCapacityRequestId, asCommandId } from "../core/factory-types.ts";
import type {
  CapacityRequestId,
  CommandId,
  FactoryStage,
  TicketKey,
} from "../core/factory-types.ts";
import { hasText } from "../core/text.ts";

/** Formats a deterministic idempotent command id: "<ticketKey>:a<attempt>:<name>:<round>". */
export const formatTicketCommandId = (
  ticketKey: TicketKey,
  attempt: number,
  name: string,
  round: number
): CommandId => {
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
};

/** Formats a deterministic Capacity request id scoped to ticket, attempt, kind, and sequence. */
export const formatCapacityRequestId = (
  ticketKey: TicketKey,
  attempt: number,
  kind: "triage" | "slot_and_spend" | "spend" | "slot",
  sequence: number
): CapacityRequestId => {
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
};

/** Formats a deterministic money-settlement command id for Capacity acknowledgements. */
export const formatMoneyCommandId = (
  targetId: string,
  action: "settle" | "release" | "collect" | "cancel" | "release_slot"
): CommandId => asCommandId(`${targetId}:${action}`);

/** Maps a ticket key and stage to its git branch name, keeping a source namespace as a path component. */
export const ticketKeyToBranchName = (
  stage: FactoryStage,
  ticketKey: TicketKey
): string => {
  const safeKey = ticketKey.replace(":", "/");
  if (stage === "prod") {
    return `factory/${safeKey}`;
  }
  return `factory-preview/${stage}/${safeKey}`;
};

const PROD_BRANCH_PATTERN =
  /^factory\/(?<ticket>(?:[a-z][a-z0-9-]*\/)?[\w-]+)$/u;
const PREVIEW_BRANCH_PATTERN =
  /^factory-preview\/(?<stage>pr-\d+)\/(?<ticket>(?:[a-z][a-z0-9-]*\/)?[\w-]+)$/u;

/** Extracts the target stage and original ticket key from a factory branch name, or null if unrelated. */
export const parseFactoryBranchName = (
  branch: string
): { readonly stage: FactoryStage; readonly branchKey: string } | null => {
  const prodMatch = PROD_BRANCH_PATTERN.exec(branch)?.groups;
  if (prodMatch && hasText(prodMatch.ticket)) {
    return { stage: "prod", branchKey: prodMatch.ticket.replace("/", ":") };
  }
  const previewMatch = PREVIEW_BRANCH_PATTERN.exec(branch)?.groups;
  if (
    previewMatch &&
    hasText(previewMatch.stage) &&
    hasText(previewMatch.ticket)
  ) {
    const prNumber = Number(previewMatch.stage.slice(3));
    return {
      stage: `pr-${prNumber}`,
      branchKey: previewMatch.ticket.replace("/", ":"),
    };
  }
  return null;
};
