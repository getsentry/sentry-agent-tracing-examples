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
    // sentry-manual: webhook-ignores-unsampled-parent
    tracesSampler: (context) => (isSentryWebhook(context) ? 1 : context.inheritOrSampleWith(1)),
  };
}

const SENTRY_WEBHOOK_PATH = "/api/webhooks/sentry";

/** True for the request span of a Sentry webhook delivery, whatever its trace header says. */
function isSentryWebhook(context: {
  readonly name: string;
  readonly attributes?: Record<string, unknown>;
  readonly normalizedRequest?: { readonly url?: string };
}): boolean {
  if (context.name.endsWith(SENTRY_WEBHOOK_PATH)) return true;
  if (context.attributes?.["url.path"] === SENTRY_WEBHOOK_PATH) return true;
  const url = context.normalizedRequest?.url;
  return url !== undefined && URL.canParse(url) && new URL(url).pathname === SENTRY_WEBHOOK_PATH;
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
