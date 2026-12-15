import * as Schema from "effect/Schema";

import type { TicketActivity } from "./factory-screen.ts";

const RoleTotals = Schema.Struct({
  role: Schema.String,
  version: Schema.String,
  runs: Schema.Number,
  failed: Schema.Number,
  costMicros: Schema.Number,
  durationMs: Schema.Number,
  example: Schema.optional(Schema.String),
});
export const EvaluationSchema = Schema.Struct({
  at: Schema.Number,
  covered: Schema.Number,
  total: Schema.Number,
  roles: Schema.Array(RoleTotals),
});
export type Evaluation = typeof EvaluationSchema.Type;
export type Run = NonNullable<TicketActivity["run"]>;

export const evaluate = (
  at: number,
  total: number,
  tickets: readonly { key: string; runs: readonly Run[] }[]
): Evaluation => {
  const groups = new Map<string, typeof RoleTotals.Type>();
  for (const ticket of tickets) {
    for (const run of ticket.runs) {
      const id = `${run.role}:${run.version}`;
      const prev = groups.get(id);
      const failed = run.outcome === "failed" || run.outcome === "needs_you";
      groups.set(id, {
        role: run.role,
        version: run.version,
        runs: (prev?.runs ?? 0) + 1,
        failed: (prev?.failed ?? 0) + Number(failed),
        costMicros: (prev?.costMicros ?? 0) + run.costMicros,
        durationMs: (prev?.durationMs ?? 0) + (run.finishedAt - run.startedAt),
        example: prev?.example ?? (failed ? ticket.key : undefined),
      });
    }
  }
  return {
    at,
    total,
    covered: tickets.length,
    roles: [...groups.values()].toSorted((a, b) => b.failed - a.failed),
  };
};
