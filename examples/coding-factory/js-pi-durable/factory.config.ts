// The factory's settings (PRD section 8). Changed by pull request; read by `alchemy.run.ts`
// at deploy time and bundled into the Worker.
import type { CriticalPath } from "./src/core/production.ts";
import {
  cloudflareSandbox,
  defineFactory,
  github,
  openrouter,
  sentry,
} from "./src/core/factory-config.ts";

export default defineFactory({
  sentryOrg: "sentry-developer-experience",
  provider: openrouter(),
  loops: {
    apps: {
      // The fixture app's project for tests against a deployed stage (PRD section 2).
      source: sentry({
        projects: ["coding-factory-fixture-prod"],
        takeIssuesFrom: ["Issue Stream"],
        only: { seenAtLeast: 3, within: "1 hour" },
      }),
      forge: github({ repos: ["getsentry/coding-factory-fixture"] }),
      runner: cloudflareSandbox(),
    },
  },
  rules: {
    reviewSlots: 3,
    dailySpend: "$20",
    ticketBudget: "$5",
    review: "ai-then-me",
  },
});

export const pagination = {
  project: "coding-factory-fixture-prod",
  repo: "getsentry/coding-factory-fixture",
  environment: "production",
  operation: "books.page",
} satisfies CriticalPath;

// Read-only diagnostic for the hand-off rule proposed for a future self-repair loop.
// sentry-manual: transition-logs
export const stuckTicketQuery = {
  dataset: "logs",
  query: "factory.ticket_state:stuck",
  groupBy: "factory.ticket_key",
} as const;
