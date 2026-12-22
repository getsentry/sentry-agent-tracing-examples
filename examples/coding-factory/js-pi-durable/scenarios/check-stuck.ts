// Optional read-only verification after a live hand-off. Never part of the offline suite.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

import { z } from "zod";

import factory, { hosting } from "../factory.config.ts";
import { hasText } from "../src/core/text.ts";

const [ticket] = process.argv.slice(2);
assert.ok(
  hasText(ticket) && /^[A-Z0-9-]+$/u.test(ticket),
  "Supply the Sentry short ID of the paused ticket"
);
// The operator diagnostic includes previews too.
// sentry-manual: transition-logs
const { dataset, groupBy, query } = {
  dataset: "logs",
  query: "factory.ticket_state:stuck",
  groupBy: "factory.ticket_key",
} as const;
// sentry-manual-end
const org = factory.sentryOrg;
const read = <T>(path: string, schema: z.ZodType<T>) =>
  schema.parse(
    JSON.parse(execFileSync("sentry", ["api", path], { encoding: "utf-8" }))
  );

const { id } = read(
  `/projects/${org}/${hosting.telemetryProject}/`,
  z.object({ id: z.string() })
);
const params = new URLSearchParams({
  dataset,
  project: id,
  statsPeriod: "24h",
  query: `${query} ${groupBy}:${ticket}`,
});
params.append("field", groupBy);
params.append("field", "count()");
const { data } = read(
  `/organizations/${org}/events/?${params.toString()}`,
  z.object({ data: z.array(z.looseObject({ "count()": z.number() })) })
);
const count = data.find((row) => row[groupBy] === ticket)?.["count()"] ?? 0;
assert.ok(count > 0, `No stuck transition for ${ticket} in the last day`);
console.log(`${ticket} entered stuck ${count} time(s) in the last day.`);
