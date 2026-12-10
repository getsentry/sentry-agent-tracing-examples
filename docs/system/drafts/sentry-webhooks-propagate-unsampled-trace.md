# Draft upstream issue: Sentry's integration webhooks pass on an unsampled trace, so the receiver's traces are dropped

**Target repo:** `getsentry/sentry`
**Status:** draft (do not file without repo owner approval)
**Found in:** `examples/coding-factory/js-pi-durable`, software factory Step 3a

## Summary

Deliveries from an internal integration (`issue`, `comment` and `event_alert` webhooks) carry `sentry-trace` and `baggage` headers from the Sentry task that sent them. Those tasks run at a sample rate of 0, so the headers say the trace isn't sampled. Recorded on 2026-12-09:

```
baggage: sentry-transaction=sentry.workflow_engine.tasks.trigger_action,sentry-sample_rate=0.0,sentry-sampled=false,...
baggage: sentry-transaction=sentry.issues.tasks.post_process.post_process_group,sentry-sample_rate=0.0,sentry-sampled=false,...
```

A receiver running a Sentry SDK continues that trace and follows its decision, so with `tracesSampleRate: 1.0` it still sends no spans for the webhook request or anything that request calls. Logs still arrive, which makes it look as though tracing is broken. In the coding factory, the trace for an issue handed over by an alert had 1 log and 0 spans until the cell added a `tracesSampler` that ignores the parent decision on the webhook route (`webhook-ignores-unsampled-parent` in the cell's ledger).

## Ask

Pick one:

- Don't send `sentry-trace`/`baggage` on webhook deliveries to integrations outside Sentry. The receiver then starts its own trace and samples it by its own rate. Or:
- Send them without a sampling decision (no `-0` flag in `sentry-trace`, no `sentry-sampled` in `baggage`), so the receiver decides.

Either way, document what a webhook receiver should expect.
