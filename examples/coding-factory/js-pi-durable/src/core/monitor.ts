import * as Schema from "effect/Schema";

// Safe to show on the board. Query filters can contain customer data.
export const MonitorReadingSchema = Schema.Struct({
  signal: Schema.Literals(["spans", "logs", "metrics"]),
  aggregate: Schema.optional(Schema.String),
  detectedAt: Schema.String,
  windowSeconds: Schema.Number,
  value: Schema.NullOr(Schema.Number),
  conditions: Schema.Array(
    Schema.Struct({ type: Schema.String, comparison: Schema.Number })
  ),
});
export type MonitorReading = typeof MonitorReadingSchema.Type;

export interface MonitorEvidence {
  readonly reading: MonitorReading;
  readonly aggregate: string;
  readonly query: string;
  readonly environment?: string;
  readonly subtitle?: string;
}
