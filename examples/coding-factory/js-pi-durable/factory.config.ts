// The factory's settings (PRD section 8). Changed by pull request; read by `alchemy.run.ts`
// at deploy time and bundled into the Worker.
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

// Step 3 checks the input to the "factory: too many stuck" monitor before loop 2 enables it.
// sentry-manual: transition-logs
export const stuckTicketQuery = {
  dataset: "logs",
  query: "factory.ticket_state:stuck",
  groupBy: "factory.ticket_key",
} as const;
