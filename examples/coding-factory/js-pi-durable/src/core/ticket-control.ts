import * as Schema from "effect/Schema";

// The form and the Ticket RPC share one contract. Only Resume carries an instruction.
const target = {
  ticket: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  revision: Schema.String.check(Schema.isPattern(/^\d+-\d+$/u)),
};
export const TicketControlSchema = Schema.Union([
  Schema.Struct({
    ...target,
    action: Schema.Literal("resume"),
    hint: Schema.optional(Schema.String.check(Schema.isMaxLength(1000))),
  }),
  Schema.Struct({ ...target, action: Schema.Literal("ignore") }),
  Schema.Struct({ ...target, action: Schema.Literal("acknowledge") }),
]);
export type TicketControl = typeof TicketControlSchema.Type;

export const decodeControl = Schema.decodeUnknownOption(TicketControlSchema);
