import config from "../../factory.config.ts";
import { SentryApi } from "../adapters/sentry-api.ts";
import type { WatchedProjects } from "../adapters/sentry-webhooks.ts";
import { DEFAULT_SENTRY_API_BASE_URL, readFactoryEnv } from "../core/factory-env.ts";
import { parseUsdToMicros } from "../core/factory-config.ts";
import type { FactoryStage } from "../core/factory-types.ts";
import type { CapacityLimitsConfig } from "../machines/capacity-machine.ts";
import { INITIAL_SETUP_STATE, setupMachine, type SetupState } from "../machines/setup-machine.ts";
import type { FactoryWorkerEnv } from "./worker-env.ts";

/** The factory's settings, bundled from factory.config.ts. */
export const factoryConfig = config;

/**
 * Whether setup's GitHub App step is enforced. The GitHub App arrives in a later Step 3 PR;
 * until then setup goes from "needs the GitHub App" straight on, so Sentry intake can run.
 */
const GITHUB_APP_REQUIRED = false;

export function stageOf(env: FactoryWorkerEnv): FactoryStage {
  return readFactoryEnv({ FACTORY_STAGE: env.FACTORY_STAGE }).factoryStage;
}

/** Setup state (PRD 6.5) from what this stage has been given. Until `ready`, webhooks are dropped. */
export function setupStateOf(env: FactoryWorkerEnv): SetupState {
  let state = setupMachine.transition(INITIAL_SETUP_STATE, { kind: "first_deploy" }).next;
  if (env.GITHUB_APP_ID || !GITHUB_APP_REQUIRED) {
    state = setupMachine.transition(state, { kind: "github_app_created" }).next;
  }
  if (env.SENTRY_WEBHOOK_SECRET && env.SENTRY_INTERNAL_TOKEN) {
    state = setupMachine.transition(state, { kind: "sentry_integration_configured" }).next;
  }
  return state;
}

export function watchedProjectsOf(env: FactoryWorkerEnv): WatchedProjects {
  const slugById = JSON.parse(env.FACTORY_PROJECTS || "{}") as Record<string, string>;
  return { slugById, slugs: new Set(Object.values(slugById)) };
}

/** The loop a project belongs to, from factory.config.ts. */
export function loopOfProject(projectSlug: string): string | undefined {
  return Object.entries(config.loops).find(([, loop]) => loop.source.projects.includes(projectSlug))?.[0];
}

export function capacityLimits(): CapacityLimitsConfig {
  return {
    reviewSlots: config.rules.reviewSlots,
    dailySpendMicros: parseUsdToMicros(config.rules.dailySpend),
  };
}

export function sentryApiOf(env: FactoryWorkerEnv): SentryApi {
  return new SentryApi({
    baseUrl: env.SENTRY_API_BASE_URL || DEFAULT_SENTRY_API_BASE_URL,
    org: config.sentryOrg,
    token: env.SENTRY_INTERNAL_TOKEN,
  });
}

/**
 * A preview stage rehearses: real reads, but no writes to a ticket's source (PRD 2,
 * "rehearsal"), so it can't claim or note an issue that `prod` owns.
 */
export function writesToSource(env: FactoryWorkerEnv): boolean {
  return stageOf(env) === "prod";
}
