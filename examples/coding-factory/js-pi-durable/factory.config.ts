// The factory's settings (PRD section 8). Changed by pull request; read by `alchemy.run.ts`
// at deploy time and bundled into the Worker.
import { z } from "zod";

import type { ReleaseCheck } from "./src/factory.ts";
import {
  cloudflareSandbox,
  defineFactory,
  github,
  sentry,
} from "./src/factory.ts";

// sentry-manual: operator-evidence
const page = z.object({
  "books.page": z.string().nullable(),
  "books.outcome": z.string().nullable(),
  "count()": z.number(),
});

export const pagination = {
  project: "coding-factory-fixture-prod",
  repo: "getsentry/coding-factory-fixture",
  environment: "production",
  operation: "books.page",
  fields: ["books.page", "books.outcome"],
  label: "GET /books",
  instructions:
    "After deployment, probe the first and last book pages on the merge SHA. Both must return the expected books. An empty page with HTTP 200 also fails.",
  evaluate(rows) {
    let first = 0;
    let last = 0;
    let failures = 0;
    for (const item of rows) {
      const row = page.parse(item);
      const count = row["count()"];
      const outcome = row["books.outcome"];
      if (outcome === "error" || outcome === "incorrect") {
        failures += count;
      }
      if (outcome === "correct") {
        if (row["books.page"] === "first") {
          first += count;
        }
        if (row["books.page"] === "last") {
          last += count;
        }
      }
    }
    return {
      passed: first > 0 && last > 0,
      failures,
      summary: `First page ${first} correct · Last page ${last} correct`,
    };
  },
} satisfies ReleaseCheck;
// sentry-manual-end

export default defineFactory({
  sentryOrg: "sentry-developer-experience",
  loops: {
    apps: {
      // The fixture app's project for tests against a deployed stage (PRD section 2).
      source: sentry({
        projects: [pagination.project],
        takeIssuesFrom: ["Issue Stream"],
        only: { seenAtLeast: 3, within: "1 hour" },
      }),
      forge: github({ repos: [pagination.repo] }),
      releaseCheck: pagination,
      runner: cloudflareSandbox(),
    },
  },
  rules: {
    reviewSlots: 3,
    dailySpend: "$20",
    ticketBudget: "$5",
  },
});

// Read-only diagnostic for the hand-off rule proposed for a future self-repair loop.
// sentry-manual: transition-logs
export const stuckTicketQuery = {
  dataset: "logs",
  query: "factory.ticket_state:stuck",
  groupBy: "factory.ticket_key",
} as const;
