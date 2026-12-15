import config from "../../factory.config.ts";
import { GitHubApi } from "../adapters/github-api.ts";
import { SentryApi } from "../adapters/sentry-api.ts";
import type { WatchedProjects } from "../adapters/sentry-webhooks.ts";
import type { ExtensionContext } from "../core/extensions.ts";
import { parseUsdToMicros } from "../core/factory-config.ts";
import {
  DEFAULT_GITHUB_API_BASE_URL,
  DEFAULT_SENTRY_API_BASE_URL,
  readFactoryEnv,
} from "../core/factory-env.ts";
import type { FactoryStage } from "../core/factory-types.ts";
import type { CapacityLimitsConfig } from "../machines/capacity-machine.ts";
import {
  INITIAL_SETUP_STATE,
  setupMachine,
} from "../machines/setup-machine.ts";
import type { SetupState } from "../machines/setup-machine.ts";
import type { FactoryWorkerEnv } from "./worker-env.ts";

/** The factory's settings, bundled from factory.config.ts. */
export const factoryConfig = config;

export function stageOf(env: FactoryWorkerEnv): FactoryStage {
  return readFactoryEnv({ FACTORY_STAGE: env.FACTORY_STAGE }).factoryStage;
}

/** Resolve the wizard's credentials only for a stage that needs them. Never mutate shared bindings. */
export async function configuredStage(
  env: FactoryWorkerEnv
): Promise<FactoryWorkerEnv> {
  if (
    !env.FACTORY_ENCRYPTION_KEY ||
    (env.GITHUB_APP_ID &&
      env.GITHUB_APP_PRIVATE_KEY &&
      env.SENTRY_INTERNAL_TOKEN)
  ) {
    return env;
  }
  const saved = await env.SETUP.getByName("setup").credentials();
  const app =
    saved.installed && !(env.GITHUB_APP_ID && env.GITHUB_APP_PRIVATE_KEY)
      ? saved.github
      : undefined;
  return {
    ...env,
    ...(app ? { GITHUB_APP_ID: app.id, GITHUB_APP_PRIVATE_KEY: app.pem } : {}),
    SENTRY_INTERNAL_TOKEN: env.SENTRY_INTERNAL_TOKEN || saved.token,
  };
}

/** Setup state (PRD 6.5) from what this stage has been given. Until `ready`, webhooks are dropped. */
export function setupStateOf(env: FactoryWorkerEnv): SetupState {
  let state = setupMachine.transition(INITIAL_SETUP_STATE, {
    kind: "first_deploy",
  }).next;
  if (
    env.GITHUB_APP_ID &&
    env.GITHUB_APP_PRIVATE_KEY &&
    env.GITHUB_WEBHOOK_SECRET
  ) {
    state = setupMachine.transition(state, { kind: "github_app_created" }).next;
  }
  if (env.SENTRY_WEBHOOK_SECRET && env.SENTRY_INTERNAL_TOKEN) {
    state = setupMachine.transition(state, {
      kind: "sentry_integration_configured",
    }).next;
  }
  return state;
}

export function watchedProjectsOf(env: FactoryWorkerEnv): WatchedProjects {
  const slugById = JSON.parse(env.FACTORY_PROJECTS || "{}") as Record<
    string,
    string
  >;
  return { slugById, slugs: new Set(Object.values(slugById)) };
}

export function extensionContext(env: FactoryWorkerEnv): ExtensionContext {
  return {
    stage: stageOf(env),
    secret(name) {
      const value = env[`FACTORY_EXT_${name}`];
      if (!config.extensionSecrets?.includes(name) || !value) {
        throw new Error(`Missing factory extension secret: ${name}`);
      }
      return value;
    },
  };
}

/** Project names are scoped to their source. */
export function loopOfProject(
  projectSlug: string,
  source = "sentry"
): string | undefined {
  return Object.entries(config.loops).find(
    ([, loop]) =>
      (loop.source.kind === "custom" ? loop.source.name : loop.source.kind) ===
        source && loop.source.projects.includes(projectSlug)
  )?.[0];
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

export function gitHubApiOf(env: FactoryWorkerEnv): GitHubApi {
  return new GitHubApi({
    baseUrl: env.GITHUB_API_BASE_URL || DEFAULT_GITHUB_API_BASE_URL,
    appId: env.GITHUB_APP_ID || undefined,
    privateKey: env.GITHUB_APP_PRIVATE_KEY || undefined,
  });
}

/** Repositories served by the stage's GitHub App. */
export function factoryRepos(): ReadonlySet<string> {
  return new Set(
    Object.values(config.loops).flatMap((loop) =>
      loop.forge.kind === "github" ? (loop.forge.repos ?? []) : []
    )
  );
}

/**
 * A preview stage rehearses: real reads, but no writes to a ticket's source (PRD 2,
 * "rehearsal"), so it can't claim or note an issue that `prod` owns.
 */
export function writesToSource(env: FactoryWorkerEnv): boolean {
  return stageOf(env) === "prod";
}
