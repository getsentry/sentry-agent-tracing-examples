// Copy to factory.config.ts. Keep credentials in deployment secrets.
import {
  cloudflareSandbox,
  defineFactory,
  github,
  sentry,
} from "./src/factory.ts";

export const hosting = {
  workersSubdomain: "acme",
  // Set this to a hostname on your Cloudflare account to use a custom domain.
  productionDomain: "",
  stateBucket: "coding-factory-alchemy-state",
  telemetryProject: "factory-agents",
};

// The optional monitor stack manages only the monitors you declare here.
export const monitors = {};

export default defineFactory({
  sentryOrg: "acme",
  loops: {
    apps: {
      // Start with manual assignment. Add "Issue Stream" to enable automatic hand-off.
      source: sentry({ projects: ["catalog-api"], takeIssuesFrom: [] }),
      forge: github({ repos: ["acme/catalog"] }),
      runner: cloudflareSandbox(),
    },
  },
  rules: { reviewSlots: 1, dailySpend: "$10", ticketBudget: "$5" },
});
