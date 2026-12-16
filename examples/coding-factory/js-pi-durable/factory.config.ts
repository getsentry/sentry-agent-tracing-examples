// The factory's settings (PRD section 8). Changed by pull request; read by `alchemy.run.ts`
// at deploy time and bundled into the Worker.
import { z } from "zod";

import type { ReleaseCheck } from "./src/factory.ts";
import {
  cloudflareSandbox,
  defineFactory,
  defineStep,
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

// sentry-manual: monitor-evidence
export const stuckMonitor = {
  name: "factory: too many stuck",
  enabled: true,
  event: "trace_item_log",
  aggregate: "count_unique(factory.ticket_key)",
  query: "factory.stage:prod factory.loop:apps factory.ticket_state:stuck",
  environment: null,
  timeWindow: 3600,
  trigger: "gt",
  threshold: 2,
  extrapolationMode: "unknown",
} as const;
// sentry-manual-end

// Production reviews stopped app tickets. A review cannot trigger another review.
export const factoryReview = {
  source: sentry({
    projects: ["coding-factory-js-pi-durable"],
    takeIssuesFrom: [stuckMonitor.name],
    only: { seenAtLeast: 1, within: "1 hour" },
  }),
  forge: github({ repos: ["getsentry/sentry-agent-tracing-examples"] }),
  runner: cloudflareSandbox(),
  afterFix: [
    defineStep({
      name: "agent-files-only",
      async run({ patch }) {
        const diff = await patch();
        const files = diff
          .split("\n")
          .filter((line) => line.startsWith("diff --git "));
        const allowed =
          /^diff --git a\/(?<path>examples\/coding-factory\/js-pi-durable\/(?:src\/agents\/[\w.-]+\.ts|scenarios\/run\.ts|emulate\.yaml)) b\/\k<path>$/u;
        if (!files.every((line) => allowed.test(line))) {
          return {
            pass: false,
            reason:
              "Limit changes to the Factory agent TypeScript files, scenarios/run.ts and emulate.yaml.",
          };
        }
        if (
          !files.some((line) =>
            /(?:\.test\.ts|\/scenarios\/run\.ts|\/emulate\.yaml)$/u.test(line)
          )
        ) {
          return {
            pass: false,
            reason: "Include a regression test or a replay of the failure.",
          };
        }
        return { pass: true };
      },
    }),
  ],
};

const factory = defineFactory({
  sentryOrg: "sentry-developer-experience",
  loops: {
    factory: factoryReview,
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

export default factory;

// Preview stages must neither process production stops nor require access to this repository.
export const factoryForStage = (stage: string) =>
  stage === "prod"
    ? factory
    : {
        ...factory,
        loops: Object.fromEntries(
          Object.entries(factory.loops).filter(
            ([, loop]) => loop.source !== factoryReview.source
          )
        ),
      };

// The operator diagnostic includes previews too.
// sentry-manual: transition-logs
export const stuckTicketQuery = {
  dataset: "logs",
  query: "factory.ticket_state:stuck",
  groupBy: "factory.ticket_key",
} as const;
