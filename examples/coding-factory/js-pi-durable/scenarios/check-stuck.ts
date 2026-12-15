// Optional read-only verification after a live hand-off. Never part of the offline suite.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

import factory, { stuckTicketQuery } from "../factory.config.ts";

const ticket = process.argv[2];
assert(
  ticket && /^[A-Z0-9-]+$/.test(ticket),
  "Supply the Sentry short ID of the paused ticket"
);
const { dataset, groupBy, query } = stuckTicketQuery;
const org = factory.sentryOrg;
function read(path: string) {
  return JSON.parse(
    execFileSync("sentry", ["api", path], { encoding: "utf-8" })
  );
}

const { id } = read(`/projects/${org}/coding-factory-js-pi-durable/`);
const params = new URLSearchParams({
  dataset,
  project: id,
  statsPeriod: "24h",
  query: `${query} ${groupBy}:${ticket}`,
});
params.append("field", groupBy);
params.append("field", "count()");
const { data } = read(`/organizations/${org}/events/?${params}`);
const count = data.find(
  (row: Record<string, unknown>) => row[groupBy] === ticket
)?.["count()"];
assert(count > 0, `No stuck transition for ${ticket} in the last day`);
console.log(`${ticket} entered stuck ${count} time(s) in the last day.`);
