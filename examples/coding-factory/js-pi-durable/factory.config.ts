// The public example's installation. For your own, start with factory.starter.ts.
import config, { pagination } from "./reference.ts";
import { stuckMonitor } from "./src/core/stuck-monitor.ts";

export { default } from "./reference.ts";
export const hosting = {
  workersSubdomain: "sentry-internal",
  productionDomain: "factory.sentry.new",
  stateBucket: "coding-factory-alchemy-state",
  telemetryProject: "coding-factory-js-pi-durable",
};

// sentry-manual: monitor-evidence
// coding-factory-fixture-prod
const projectId = "4512575495143424";
export const monitors = {
  ...(config.loops.factory?.reviewStoppedTickets === true
    ? {
        StuckAppTickets: {
          projectId: "4512573737336832",
          settings: stuckMonitor,
        },
      }
    : {}),
  IncorrectBookPages: {
    projectId,
    settings: {
      name: "Incorrect book pages",
      enabled: true,
      event: "trace_item_span",
      aggregate: "count()",
      query: `span.op:${pagination.operation} books.outcome:incorrect`,
      environment: pagination.environment,
      timeWindow: 3600,
      trigger: "gt",
      threshold: 0,
      extrapolationMode: "unknown",
    },
  },
} as const;
// sentry-manual-end
