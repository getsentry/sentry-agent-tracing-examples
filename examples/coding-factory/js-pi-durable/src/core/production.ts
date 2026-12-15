import * as Schema from "effect/Schema";

// The two page requests are the control and the operation that exposed the bug.
export interface CriticalPath {
  readonly project: string;
  readonly repo: string;
  readonly environment: string;
  readonly operation: string;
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
  ]),
  first: Schema.Number,
  last: Schema.Number,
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
  startedAt: number
): Verification => ({
  release,
  startedAt,
  nextCheck: startedAt + 2 * minute,
  status: "waiting",
  first: 0,
  last: 0,
  failures: 0,
});

export interface PageCount {
  readonly "books.page": string | null;
  readonly "books.outcome": string | null;
  readonly "count()": number;
}

// Each read covers the whole release window. Never add two overlapping snapshots.
export const verify = (
  previous: Verification,
  rows: readonly PageCount[] | undefined,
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
  if (!rows) {
    return {
      ...previous,
      nextCheck,
      status: previous.status === "verified" ? "verified" : "unavailable",
    };
  }
  let failures = 0;
  let first = 0;
  let last = 0;
  for (const row of rows) {
    const count = row["count()"];
    if (
      row["books.outcome"] === "error" ||
      row["books.outcome"] === "incorrect"
    ) {
      failures += count;
    }
    if (row["books.outcome"] !== "correct") {
      continue;
    }
    if (row["books.page"] === "first") {
      first += count;
    }
    if (row["books.page"] === "last") {
      last += count;
    }
  }
  let status: Verification["status"] =
    nextCheck === undefined ? "insufficient" : "waiting";
  if (failures > 0) {
    status = "regressed";
  } else if (first > 0 && last > 0) {
    status = "verified";
  }
  return {
    release: previous.release,
    startedAt: previous.startedAt,
    checkedAt: now,
    nextCheck: failures ? undefined : nextCheck,
    status,
    first,
    last,
    failures,
  };
};
