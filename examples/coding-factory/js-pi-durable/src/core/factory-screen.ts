import * as Schema from "effect/Schema";

import { EvaluationSchema } from "./evaluation.ts";
import { MODEL_ROUTES } from "./factory-types.ts";
import { MonitorReadingSchema } from "./monitor.ts";
import { VerificationSchema } from "./production.ts";

// A run is an operation, distinct from the ticket's attempt and review round.
// The board never needs the input hash, raw submission or operator hint.
const RunSummary = Schema.Struct({
  id: Schema.String,
  role: Schema.Literals(["triager", "fixer", "reviewer"]),
  version: Schema.String,
  provider: Schema.String,
  model: Schema.String,
  outcome: Schema.String,
  round: Schema.optional(Schema.Number),
  startCommit: Schema.optional(Schema.String),
  commit: Schema.optional(Schema.String),
  costMicros: Schema.Number,
  startedAt: Schema.Number,
  finishedAt: Schema.Number,
});

export const TicketActivitySchema = Schema.Struct({
  at: Schema.Number,
  attempt: Schema.Number,
  event: Schema.String,
  run: Schema.optional(RunSummary),
  state: Schema.String,
  spendMicros: Schema.Number,
});
export type TicketActivity = typeof TicketActivitySchema.Type;
export const ActivityPageSchema = Schema.Struct({
  entries: Schema.Array(TicketActivitySchema),
  before: Schema.optional(Schema.Number),
});
export type ActivityPage = typeof ActivityPageSchema.Type;

// Only the information the page needs crosses the Worker boundary. Never serialize
// a command (prompts), ticket record (evidence), or the setup object's stored data.
export const TicketRowSchema = Schema.Struct({
  key: Schema.String,
  project: Schema.optional(Schema.String),
  activity: Schema.Array(TicketActivitySchema),
  before: Schema.optional(Schema.Number),
  title: Schema.String,
  issueUrl: Schema.optional(Schema.String),
  issueTraceId: Schema.optional(Schema.String),
  reviewBudget: Schema.optional(Schema.String),
  reviewNote: Schema.optional(Schema.String),
  state: Schema.String,
  attempt: Schema.Number,
  revision: Schema.String,
  spendMicros: Schema.Number,
  budgetMicros: Schema.Number,
  budgetSpentMicros: Schema.Number,
  phase: Schema.String,
  verification: Schema.optional(VerificationSchema),
  monitor: Schema.optional(MonitorReadingSchema),
  missing: Schema.optional(Schema.Array(Schema.String)),
  sourceWarning: Schema.optional(Schema.String),
  goal: Schema.optional(Schema.Literals(["fix", "instrument"])),
  step: Schema.optional(Schema.String),
  reason: Schema.optional(Schema.String),
  pull: Schema.optional(
    Schema.Struct({
      url: Schema.optional(Schema.String),
      repo: Schema.String,
      number: Schema.Number,
      previous: Schema.optional(Schema.Boolean),
    })
  ),
});

const stage = {
  stage: Schema.String,
  org: Schema.String,
  team: Schema.String,
  repos: Schema.Array(Schema.String),
  projects: Schema.Array(Schema.String),
};

export const FactoryScreenSchema = Schema.TaggedUnion({
  SignedOut: { configured: Schema.Boolean },
  Setup: {
    ...stage,
    step: Schema.Literals(["github", "install", "sentry", "missing_key"]),
    manifest: Schema.optional(Schema.String),
    state: Schema.optional(Schema.String),
    app: Schema.optional(Schema.String),
    integration: Schema.String,
  },
  Floor: {
    ...stage,
    modelRoute: Schema.Literals(MODEL_ROUTES),
    capacity: Schema.Struct({
      evaluation: Schema.optional(EvaluationSchema),
      dayKey: Schema.String,
      reviewSlots: Schema.Number,
      slotsHeld: Schema.Number,
      dailySpendMicros: Schema.Number,
      spentTodayMicros: Schema.Number,
      reservedMicros: Schema.Number,
      waiting: Schema.Number,
    }),
    tickets: Schema.Array(TicketRowSchema),
    total: Schema.Number,
    page: Schema.Number,
    pages: Schema.Number,
  },
});

export type FactoryScreen = typeof FactoryScreenSchema.Type;
export type TicketRow = typeof TicketRowSchema.Type;
