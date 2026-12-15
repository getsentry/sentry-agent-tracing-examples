import * as Schema from "effect/Schema";
import { MODEL_ROUTES } from "./factory-types.ts";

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

export const TicketActivity = Schema.Struct({
  at: Schema.Number,
  attempt: Schema.Number,
  event: Schema.String,
  run: Schema.optional(RunSummary),
  state: Schema.String,
  spendMicros: Schema.Number,
});
export type TicketActivity = typeof TicketActivity.Type;

// Only the information the page needs crosses the Worker boundary. Never serialize
// a command (prompts), ticket record (evidence), or the setup object's stored data.
export const TicketRow = Schema.Struct({
  key: Schema.String,
  project: Schema.optional(Schema.String),
  activity: Schema.Array(TicketActivity),
  title: Schema.String,
  issueUrl: Schema.optional(Schema.String),
  state: Schema.String,
  attempt: Schema.Number,
  revision: Schema.String,
  spendMicros: Schema.Number,
  budgetMicros: Schema.Number,
  budgetSpentMicros: Schema.Number,
  phase: Schema.String,
  step: Schema.optional(Schema.String),
  reason: Schema.optional(Schema.String),
  pull: Schema.optional(Schema.Struct({ repo: Schema.String, number: Schema.Number, previous: Schema.optional(Schema.Boolean) })),
});

const stage = {
  stage: Schema.String,
  org: Schema.String,
  team: Schema.String,
  repos: Schema.Array(Schema.String),
  projects: Schema.Array(Schema.String),
};

export const FactoryScreen = Schema.TaggedUnion({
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
      dayKey: Schema.String,
      reviewSlots: Schema.Number,
      slotsHeld: Schema.Number,
      dailySpendMicros: Schema.Number,
      spentTodayMicros: Schema.Number,
      reservedMicros: Schema.Number,
      waiting: Schema.Number,
    }),
    tickets: Schema.Array(TicketRow),
    total: Schema.Number,
    page: Schema.Number,
    pages: Schema.Number,
  },
});

export type FactoryScreen = typeof FactoryScreen.Type;
export type TicketRow = typeof TicketRow.Type;
