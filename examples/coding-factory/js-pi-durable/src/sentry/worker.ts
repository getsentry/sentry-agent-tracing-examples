import type { CloudflareOptions } from "@sentry/cloudflare";
import * as Sentry from "@sentry/cloudflare";
import type { DurableObject } from "cloudflare:workers";
import { createSentryBaselineOptions } from "./baseline.ts";

interface SentryEnv {
  readonly SENTRY_DSN?: string;
}

function factorySentryOptions(env: SentryEnv): CloudflareOptions {
  return {
    ...createSentryBaselineOptions(env),
    // sentry-manual: trace-propagation-bindings
    rpcTracePropagationBindings: ["TICKET", "CAPACITY", "INBOX"],
  };
}

/** Wraps the Worker's default export, as the baseline for `@sentry/cloudflare` does. */
export function withFactorySentry<E extends SentryEnv>(handler: ExportedHandler<E>): ExportedHandler<E> {
  // sentry-manual: cloudflare-baseline-wrap
  return Sentry.withSentry<E, unknown, unknown, ExportedHandler<E>>(
    (env) => factorySentryOptions(env),
    handler,
  );
}

/** Wraps a Durable Object class so its requests, RPC calls and alarms are traced. */
export function instrumentFactoryDurableObject<
  // oxlint-disable-next-line no-explicit-any -- each class has its own env type
  C extends new (state: DurableObjectState, env: any) => DurableObject,
>(durableObjectClass: C): C {
  // sentry-manual: cloudflare-baseline-wrap
  return Sentry.instrumentDurableObjectWithSentry<SentryEnv, DurableObject, C>(
    (env) => factorySentryOptions(env),
    durableObjectClass,
  );
}
