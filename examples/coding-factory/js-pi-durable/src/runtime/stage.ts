import { z } from "zod";

import config from "#factory";

import { GitHubApi } from "../adapters/github-api.ts";
import { SentryApi } from "../adapters/sentry-api.ts";
import type { WatchedProjects } from "../adapters/sentry-webhooks.ts";
import type { ExtensionContext } from "../core/extensions.ts";
import {
  factoryForStage,
  githubRepositories,
  parseUsdToMicros,
} from "../core/factory-config.ts";
import {
  DEFAULT_GITHUB_API_BASE_URL,
  DEFAULT_SENTRY_API_BASE_URL,
  parseFactoryStage,
} from "../core/factory-env.ts";
import type { FactoryStage } from "../core/factory-types.ts";
import { hasText, nonEmpty } from "../core/text.ts";
import type { CapacityLimitsConfig } from "../machines/capacity-machine.ts";
import {
  INITIAL_SETUP_STATE,
  setupMachine,
} from "../machines/setup-machine.ts";
import type { SetupState } from "../machines/setup-machine.ts";
import type { FactoryWorkerEnv } from "./worker-env.ts";

/** The factory's settings, bundled from factory.config.ts. */
export { default as factoryConfig } from "#factory";

export const stageOf = (env: FactoryWorkerEnv): FactoryStage =>
  parseFactoryStage(env.FACTORY_STAGE);

/** Resolve the wizard's credentials only for a stage that needs them. Never mutate shared bindings. */
export const configuredStage = async (
  env: FactoryWorkerEnv
): Promise<FactoryWorkerEnv> => {
  if (
    !hasText(env.FACTORY_ENCRYPTION_KEY) ||
    (hasText(env.GITHUB_APP_ID) &&
      hasText(env.GITHUB_APP_PRIVATE_KEY) &&
      hasText(env.SENTRY_INTERNAL_TOKEN))
  ) {
    return env;
  }
  const saved = await env.SETUP.getByName("setup").credentials();
  const app =
    saved.installed === true &&
    !(hasText(env.GITHUB_APP_ID) && hasText(env.GITHUB_APP_PRIVATE_KEY))
      ? saved.github
      : undefined;
  return {
    ...env,
    ...(app ? { GITHUB_APP_ID: app.id, GITHUB_APP_PRIVATE_KEY: app.pem } : {}),
    SENTRY_INTERNAL_TOKEN: nonEmpty(env.SENTRY_INTERNAL_TOKEN) ?? saved.token,
  };
};

/** Setup state (PRD 6.5) from what this stage has been given. Until `ready`, webhooks are dropped. */
export const setupStateOf = (env: FactoryWorkerEnv): SetupState => {
  let state = setupMachine.transition(INITIAL_SETUP_STATE, {
    kind: "first_deploy",
  }).next;
  if (
    hasText(env.GITHUB_APP_ID) &&
    hasText(env.GITHUB_APP_PRIVATE_KEY) &&
    hasText(env.GITHUB_WEBHOOK_SECRET)
  ) {
    state = setupMachine.transition(state, { kind: "github_app_created" }).next;
  }
  if (
    hasText(env.SENTRY_WEBHOOK_SECRET) &&
    hasText(env.SENTRY_INTERNAL_TOKEN)
  ) {
    state = setupMachine.transition(state, {
      kind: "sentry_integration_configured",
    }).next;
  }
  return state;
};

export const watchedProjectsOf = (env: FactoryWorkerEnv): WatchedProjects => {
  const slugById = z
    .record(z.string(), z.string())
    .parse(JSON.parse(env.FACTORY_PROJECTS || "{}"));
  const alerts = new Set(
    Object.values(factoryForStage(config, stageOf(env)).loops).flatMap(
      ({ source }) =>
        source.kind === "sentry" && source.takeIssuesFrom.length
          ? source.projects
          : []
    )
  );
  return { slugById, slugs: new Set(Object.values(slugById)), alerts };
};

export const extensionContext = (env: FactoryWorkerEnv): ExtensionContext => ({
  stage: stageOf(env),
  secret(name) {
    const value = env[`FACTORY_EXT_${name}`];
    if (config.extensionSecrets?.includes(name) !== true || !hasText(value)) {
      throw new Error(`Missing factory extension secret: ${name}`);
    }
    return value;
  },
});

/** Project names are scoped to their source. */
export const loopOfProject = (
  projectSlug: string,
  source = "sentry"
): string | undefined =>
  Object.entries(config.loops).find(
    ([, loop]) =>
      (loop.source.kind === "custom" ? loop.source.name : loop.source.kind) ===
        source && loop.source.projects.includes(projectSlug)
  )?.[0];

export const capacityLimits = (): CapacityLimitsConfig => ({
  reviewSlots: config.rules.reviewSlots,
  dailySpendMicros: parseUsdToMicros(config.rules.dailySpend),
});

export const sentryApiOf = (env: FactoryWorkerEnv): SentryApi =>
  new SentryApi({
    baseUrl: nonEmpty(env.SENTRY_API_BASE_URL) ?? DEFAULT_SENTRY_API_BASE_URL,
    org: config.sentryOrg,
    token: env.SENTRY_INTERNAL_TOKEN,
  });

export const gitHubApiOf = (env: FactoryWorkerEnv): GitHubApi =>
  new GitHubApi({
    baseUrl: nonEmpty(env.GITHUB_API_BASE_URL) ?? DEFAULT_GITHUB_API_BASE_URL,
    appId: nonEmpty(env.GITHUB_APP_ID),
    privateKey: nonEmpty(env.GITHUB_APP_PRIVATE_KEY),
  });

export const factoryReposOf = (env: FactoryWorkerEnv) =>
  githubRepositories(factoryForStage(config, stageOf(env)));

/**
 * A preview stage rehearses: real reads, but no writes to a ticket's source (PRD 2,
 * "rehearsal"), so it can't claim or note an issue that `prod` owns.
 */
export const writesToSource = (env: FactoryWorkerEnv): boolean =>
  stageOf(env) === "prod";
