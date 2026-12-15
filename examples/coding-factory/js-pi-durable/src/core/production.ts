import * as Schema from "effect/Schema";

/** One application check on a production release, evaluated from grouped spans. */
export interface ReleaseCheck {
  readonly project: string;
  readonly repo: string;
  readonly environment: string;
  readonly operation: string;
  readonly fields: readonly string[];
  readonly label: string;
  readonly instructions: string;
  readonly evaluate: (
    rows: readonly Record<string, unknown>[]
  ) => ReleaseResult;
}

interface ReleaseResult {
  readonly passed: boolean;
  readonly failures: number;
  readonly summary: string;
}

export const VerificationSchema = Schema.Struct({
  release: Schema.String,
  startedAt: Schema.Number,
  checkedAt: Schema.optional(Schema.Number),
  acknowledgedAt: Schema.optional(Schema.Number),
  nextCheck: Schema.optional(Schema.Number),
  status: Schema.Literals([
    "waiting",
    "verified",
    "regressed",
    "insufficient",
    "unavailable",
    "removed",
  ]),
  label: Schema.optional(Schema.String),
  summary: Schema.optional(Schema.String),
  failures: Schema.Number,
});
export type Verification = typeof VerificationSchema.Type;

export const needsAcknowledgment = (v: Verification) =>
  v.nextCheck === undefined &&
  v.acknowledgedAt === undefined &&
  (v.status === "regressed" ||
    v.status === "insufficient" ||
    v.status === "unavailable");

const minute = 60_000;
export const observationWindow = 24 * 60 * minute;
export const watchRelease = (
  release: string,
  startedAt: number,
  label: string
): Verification => ({
  label,
  release,
  startedAt,
  nextCheck: startedAt + 2 * minute,
  status: "waiting",
  failures: 0,
});

// Each read covers the whole release window. Never add two overlapping snapshots.
export const verify = (
  previous: Verification,
  result: ReleaseResult | null,
  now: number
): Verification => {
  const until = previous.startedAt + observationWindow;
  const nextCheck =
    now < until
      ? Math.min(
          until,
          now + (now - previous.startedAt < 60 * minute ? 10 : 60) * minute
        )
      : undefined;
  if (!result) {
    return {
      ...previous,
      nextCheck,
      status: previous.status === "verified" ? "verified" : "unavailable",
    };
  }
  const { passed, failures, summary } = result;
  let status: Verification["status"] =
    nextCheck === undefined ? "insufficient" : "waiting";
  if (failures > 0) {
    status = "regressed";
  } else if (passed) {
    status = "verified";
  }
  return {
    ...previous,
    checkedAt: now,
    nextCheck: failures ? undefined : nextCheck,
    status,
    summary,
    failures,
  };
};
