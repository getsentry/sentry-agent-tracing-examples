import type { CloudflareOptions } from "@sentry/cloudflare";
import * as Sentry from "@sentry/cloudflare";
import type { DurableObject } from "cloudflare:workers";
import { createSentryBaselineOptions } from "./baseline.ts";

type Integration = Extract<NonNullable<CloudflareOptions["integrations"]>, readonly unknown[]>[number];

interface SentryEnv {
  readonly SENTRY_DSN?: string;
}

function factorySentryOptions(env: SentryEnv): CloudflareOptions {
  return {
    ...createSentryBaselineOptions(env),
    // sentry-manual: trace-propagation-bindings
    rpcTracePropagationBindings: ["TICKET", "CAPACITY", "INBOX", "TRIAGER", "FIXER", "REVIEWER", "SANDBOX"],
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

/**
 * Wraps an agent's Durable Object class like the others, and names the agent on its spans.
 * Each role has its own class, so every gen_ai span its object starts is that role's.
 */
export function instrumentAgentObject<
  // oxlint-disable-next-line no-explicit-any -- each class has its own env type
  C extends new (state: DurableObjectState, env: any) => DurableObject,
>(durableObjectClass: C, role: string): C {
  // sentry-manual: cloudflare-baseline-wrap
  return Sentry.instrumentDurableObjectWithSentry<SentryEnv, DurableObject, C>(
    (env) => ({
      ...factorySentryOptions(env),
      // sentry-manual: agent-name-per-role
      integrations: (defaults) => [...defaults, agentNameIntegration(role)],
    }),
    durableObjectClass,
  );
}

/** Sets gen_ai.agent.name on every gen_ai span: Sentry's pi-durable integration names no agent. */
function agentNameIntegration(role: string): Integration {
  return {
    name: "FactoryAgentName",
    setup(client) {
      // sentry-manual: agent-name-per-role
      client.on("spanStart", (span) => {
        const op = Sentry.spanToJSON(span).attributes[Sentry.SEMANTIC_ATTRIBUTE_SENTRY_OP];
        if (typeof op === "string" && op.startsWith("gen_ai.")) {
          span.setAttribute("gen_ai.agent.name", role);
        }
      });
    },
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
