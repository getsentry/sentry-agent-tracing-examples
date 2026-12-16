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
