// One pi submission. The command id survives polling, retries and machine restarts.
// The prompt stays in pi. Only a digest and typed, non-text outcomes go into run history.
import { createHash } from "node:crypto";

import pkg from "../../package.json" with { type: "json" };
import type {
  AgentRole,
  CommandId,
  AgentResultByRole,
} from "../core/factory-types.ts";
import { program } from "./program.ts";

export interface RunInput {
  readonly commandId: CommandId;
  readonly prompt: string;
  readonly deliveryId?: string;
  readonly round?: number;
  readonly startCommit?: string;
}

const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex");
export const describeRun = (
  role: AgentRole,
  model: { provider: string; id: string },
  tools: readonly string[],
  input: RunInput
) => {
  const definition = {
    role,
    provider: model.provider,
    model: model.id,
    maxTurns: program.workers[role].maxTurns,
    tools,
    harness: pkg.dependencies.agents,
    pi: pkg.dependencies["@earendil-works/pi-durable"],
  };
  return {
    ...definition,
    id: input.commandId,
    startedAt: Date.now(),
    deliveryId: input.deliveryId,
    version: digest(
      JSON.stringify([
        definition,
        program.workers[role].instructions,
        program.workers[role].to,
      ])
    ),
    inputHash: digest(input.prompt),
    round: input.round,
    startCommit: input.startCommit,
  };
};

export type Run = ReturnType<typeof describeRun>;

export const finishRun = (
  run: Run,
  costMicros: number,
  result?: AgentResultByRole[AgentRole]
) => {
  const submittedOutcome = () => {
    if (result) {
      if ("verdict" in result) {
        return result.verdict;
      }
      if ("decision" in result) {
        return result.decision;
      }
      return result.outcome;
    }
    return "failed";
  };
  const outcome = submittedOutcome();
  return {
    ...run,
    finishedAt: Date.now(),
    costMicros,
    outcome,
    commit: result && "commitSha" in result ? result.commitSha : undefined,
  };
};
export type FinishedRun = ReturnType<typeof finishRun>;
