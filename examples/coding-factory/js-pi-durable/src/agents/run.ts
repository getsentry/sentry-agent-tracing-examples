// One pi submission. The command id survives polling, retries and machine restarts.
// The prompt stays in pi. Only a digest and typed, non-text outcomes go into run history.
import { createHash } from "node:crypto";

import pkg from "../../package.json" with { type: "json" };
import type {
  AgentRole,
  CommandId,
  AgentResultByRole,
} from "../core/factory-types.ts";
import { MAX_TURNS, roleInstructions } from "./roles.ts";

export interface RunInput {
  readonly commandId: CommandId;
  readonly prompt: string;
  readonly deliveryId?: string;
  readonly round?: number;
  readonly startCommit?: string;
}

const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex");
export function describeRun(
  role: AgentRole,
  model: { provider: string; id: string },
  tools: readonly string[],
  input: RunInput
) {
  const definition = {
    role,
    provider: model.provider,
    model: model.id,
    maxTurns: MAX_TURNS[role],
    tools,
    harness: pkg.dependencies.agents,
    pi: pkg.dependencies["@earendil-works/pi-durable"],
  };
  return {
    ...definition,
    id: input.commandId,
    startedAt: Date.now(),
    deliveryId: input.deliveryId,
    version: digest(JSON.stringify([definition, roleInstructions[role]])),
    inputHash: digest(input.prompt),
    round: input.round,
    startCommit: input.startCommit,
  };
}

export type Run = ReturnType<typeof describeRun>;

export function finishRun(
  run: Run,
  costMicros: number,
  result?: AgentResultByRole[AgentRole]
) {
  const outcome = !result
    ? "failed"
    : "verdict" in result
      ? result.verdict
      : "decision" in result
        ? result.decision
        : result.outcome;
  return {
    ...run,
    finishedAt: Date.now(),
    costMicros,
    outcome,
    commit: result && "commitSha" in result ? result.commitSha : undefined,
  };
}
export type FinishedRun = ReturnType<typeof finishRun>;
