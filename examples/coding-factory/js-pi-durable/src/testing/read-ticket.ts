import * as Schema from "effect/Schema";

import { TicketActivitySchema } from "../core/factory-screen.ts";
import { MonitorReadingSchema } from "../core/monitor.ts";
import { VerificationSchema } from "../core/production.ts";

// Decode the public fields the Worker tests and checker consume from /view.
export const readTicket = Schema.decodeUnknownSync(
  Schema.Struct({
    ticketKey: Schema.String,
    state: Schema.String,
    stuckReason: Schema.optional(Schema.String),
    attempt: Schema.Number,
    goal: Schema.optional(Schema.String),
    alarm: Schema.NullOr(Schema.Number),
    budgetMicros: Schema.Number,
    budgetSpentMicros: Schema.Number,
    spendMicros: Schema.Number,
    prNumber: Schema.optional(Schema.Number),
    pendingCommands: Schema.Array(
      Schema.Struct({
        kind: Schema.String,
        commandId: Schema.String,
        retries: Schema.Number,
      })
    ),
    meta: Schema.Struct({
      issueTraceId: Schema.optional(Schema.String),
      monitor: Schema.optional(MonitorReadingSchema),
      missing: Schema.optional(Schema.Array(Schema.String)),
      activity: Schema.optional(Schema.Array(TicketActivitySchema)),
      activityCount: Schema.optional(Schema.Number),
      verification: Schema.optional(VerificationSchema),
    }),
  })
);
