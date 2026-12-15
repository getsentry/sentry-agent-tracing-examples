import { AsyncLocalStorage } from "node:async_hooks";

import type { CloudflareOptions } from "@sentry/cloudflare";
import * as Sentry from "@sentry/cloudflare";
// sentry-manual: agent-name-per-role
import { SENTRY_OP } from "@sentry/conventions/attributes";
import type { DurableObject } from "cloudflare:workers";

import type { Run } from "../agents/run.ts";
import type { FactoryWorkerEnv } from "../runtime/worker-env.ts";
import { createSentryBaselineOptions } from "./baseline.ts";

type Integration = Extract<
  NonNullable<CloudflareOptions["integrations"]>,
  readonly unknown[]
>[number];

interface SentryEnv {
  readonly SENTRY_DSN?: string;
}

const factorySentryOptions = (env: SentryEnv): CloudflareOptions => ({
  ...createSentryBaselineOptions(env),
  // sentry-manual: agent-name-per-role
  integrations: (defaults) => [...defaults, agentNameIntegration()],
  // sentry-manual: trace-propagation-bindings
  rpcTracePropagationBindings: [
    "TICKET",
    "CAPACITY",
    "INBOX",
    "TRIAGER",
    "FIXER",
    "REVIEWER",
    "SANDBOX",
  ],
  // sentry-manual: webhook-ignores-unsampled-parent
  tracesSampler: (context) =>
    isSentryWebhook(context) ? 1 : context.inheritOrSampleWith(1),
});

const SENTRY_WEBHOOK_PATH = "/api/webhooks/sentry";

/** True for the request span of a Sentry webhook delivery, whatever its trace header says. */
const isSentryWebhook = (context: {
  readonly name: string;
  readonly attributes?: Record<string, unknown>;
  readonly normalizedRequest?: { readonly url?: string };
}): boolean => {
  if (context.name.endsWith(SENTRY_WEBHOOK_PATH)) {
    return true;
  }
  if (context.attributes?.["url.path"] === SENTRY_WEBHOOK_PATH) {
    return true;
  }
  const url = context.normalizedRequest?.url;
  return (
    url !== undefined &&
    URL.canParse(url) &&
    new URL(url).pathname === SENTRY_WEBHOOK_PATH
  );
};

// Cloudflare caches one SDK client per isolate. Keep the run local to pi's work,
// even when different roles and tickets share that client.
export const activeRun = new AsyncLocalStorage<Run>();

const agentNameIntegration = (): Integration => ({
  name: "FactoryRun",
  setup(client) {
    // sentry-manual: agent-name-per-role
    client.on("spanStart", (span) => {
      const op = Sentry.spanToJSON(span).attributes[SENTRY_OP];
      if (typeof op !== "string" || !op.startsWith("gen_ai.")) {
        return;
      }
      // After recovery a tool can be dispatched by an alarm in a different async scope.
      const run = activeRun.getStore();
      const role =
        Sentry.spanToJSON(Sentry.getRootSpan(span)).attributes[
          "gen_ai.agent.name"
        ] ?? run?.role;
      if (typeof role === "string") {
        span.setAttribute("gen_ai.agent.name", role);
      }
      // sentry-manual: ticket-attributes
      if (run && op === "gen_ai.invoke_agent") {
        span.setAttributes({
          "factory.run_id": run.id,
          "factory.agent_version": run.version,
          "factory.delivery_id": run.deliveryId,
          "factory.round": run.round,
        });
      }
    });
  },
});

type FetchHandler<E> = Required<Pick<ExportedHandler<E>, "fetch">>;

/** Wraps the Worker's default export, as the baseline for `@sentry/cloudflare` does. */
export const withFactorySentry = <E extends SentryEnv>(
  handler: FetchHandler<E>
): FetchHandler<E> =>
  // sentry-manual: cloudflare-baseline-wrap
  Sentry.withSentry<E, unknown, unknown, FetchHandler<E>>(
    (env) => factorySentryOptions(env),
    handler
  );

/** Wraps a Durable Object class so its requests, RPC calls and alarms are traced. */
export const instrumentFactoryDurableObject = <
  C extends new (
    state: DurableObjectState,
    env: FactoryWorkerEnv
  ) => DurableObject<FactoryWorkerEnv>,
>(
  durableObjectClass: C
): C =>
  // sentry-manual: cloudflare-baseline-wrap
  Sentry.instrumentDurableObjectWithSentry<
    FactoryWorkerEnv,
    DurableObject<FactoryWorkerEnv>,
    C
  >((env) => factorySentryOptions(env), durableObjectClass);
