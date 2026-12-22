// Shared by the offline check and the Alchemy program. Keep deploy credentials outside the Worker.

import { Config, Effect, Redacted } from "effect";
import { z } from "zod";

import { integrationCanAccess } from "../src/adapters/sentry-access.ts";
import {
  factoryForStage,
  githubRepositories,
} from "../src/core/factory-config.ts";
import type { FactoryConfig } from "../src/core/factory-config.ts";
import {
  DEFAULT_SENTRY_API_BASE_URL,
  parseFactoryStage,
} from "../src/core/factory-env.ts";
import { readFactory } from "./definition.ts";
import { checkPreviewCleanup, checkTelemetryProject } from "./sentry.ts";

interface Hosting {
  readonly workersSubdomain: string;
  readonly productionDomain: string;
  readonly stateBucket: string;
  readonly telemetryProject: string;
}

const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;

export const deployment = (
  factory: FactoryConfig,
  hosting: Hosting,
  name: string
) => {
  const { workers } = readFactory().program;
  for (const role of ["reviewer", "fixer"] as const) {
    for (const extension of workers[role].extensions ?? []) {
      if (
        !(factory.tools ?? []).some(
          (tool) => tool.name === extension && tool.roles.includes(role)
        )
      ) {
        throw new Error(
          `No extension named ${extension} is available to the ${role}.`
        );
      }
    }
  }
  const stage = parseFactoryStage(name);
  if (stage !== name) {
    throw new Error(
      "Supply --stage prod or --stage pr-<number> without leading zeros."
    );
  }
  if (
    !label.test(hosting.workersSubdomain) ||
    !label.test(hosting.stateBucket) ||
    hosting.stateBucket.length < 3 ||
    !/^[\w.-]+$/u.test(hosting.telemetryProject)
  ) {
    throw new Error(
      "Check workersSubdomain, stateBucket and telemetryProject in factory.config.ts."
    );
  }
  const domain =
    stage === "prod" && hosting.productionDomain
      ? hosting.productionDomain
      : undefined;
  if (
    domain !== undefined &&
    (domain.endsWith(".workers.dev") ||
      !domain.includes(".") ||
      !domain.split(".").every((part) => label.test(part)))
  ) {
    throw new Error(
      "Use a custom hostname without a scheme or path. Leave productionDomain empty for workers.dev."
    );
  }
  const config = factoryForStage(factory, stage);
  if (!Object.keys(config.loops).length) {
    throw new Error("No loops are enabled for this stage.");
  }
  const workerName = `coding-factory-${stage}`;
  const origin = `https://${domain ?? `${workerName}.${hosting.workersSubdomain}.workers.dev`}`;
  const teamSlug = stage === "prod" ? "factory" : `factory-${stage}`;
  const repos = [...githubRepositories(config)];
  const projects = Object.values(config.loops).flatMap(({ source }) =>
    source.kind === "sentry" ? source.projects : []
  );
  return {
    config,
    stage,
    workerName,
    origin,
    teamSlug,
    domain,
    workersSubdomain: hosting.workersSubdomain,
    telemetryProject: hosting.telemetryProject,
    repos,
    projects,
  };
};

const optional = (name: string) =>
  Config.Redacted(name).pipe(Config.withDefault(Redacted.make("")));
const present = (secret: Redacted.Redacted) =>
  Boolean(Redacted.value(secret).trim());

// sentry-manual: factory-sign-in
const signInSettings = Effect.gen(function* readSignInSettings() {
  const operator = yield* Config.String("FACTORY_OPERATOR_ID").pipe(
    Config.withDefault("")
  );
  const clientId = yield* Config.String("SENTRY_OAUTH_CLIENT_ID").pipe(
    Config.withDefault("")
  );
  const clientSecret = yield* optional("SENTRY_OAUTH_CLIENT_SECRET");
  const login = Boolean(operator || clientId || present(clientSecret));
  if (
    login &&
    (!/^\d+$/u.test(operator) || !clientId.trim() || !present(clientSecret))
  ) {
    throw new Error(
      "Set the numeric FACTORY_OPERATOR_ID, SENTRY_OAUTH_CLIENT_ID and SENTRY_OAUTH_CLIENT_SECRET together."
    );
  }
  const integrationToken = yield* optional("SENTRY_INTERNAL_TOKEN");

  return { operator, clientId, clientSecret, integrationToken, login };
});
// sentry-manual-end

export const stageCredentials = ({
  stage,
  config,
  repos,
}: ReturnType<typeof deployment>) =>
  Effect.gen(function* readStageCredentials() {
    const directStage = yield* Config.String("FACTORY_DIRECT_STAGE").pipe(
      Config.withDefault("")
    );
    if (directStage && directStage !== stage) {
      throw new Error(
        "FACTORY_DIRECT_STAGE must match --stage. Clear it to deploy with OpenRouter."
      );
    }
    const route = directStage ? "direct" : "openrouter";
    const required = [
      "CLOUDFLARE_ACCOUNT_ID",
      "CLOUDFLARE_API_TOKEN",
      "ALCHEMY_STATE_PASSPHRASE",
      "SENTRY_AUTH_TOKEN",
      "SENTRY_UPLOAD_TOKEN",
      "SENTRY_DSN",
      ...(repos.length ? ["GITHUB_DEPLOY_TOKEN"] : []),
      ...(route === "direct"
        ? ["ANTHROPIC_API_KEY", "OPENAI_API_KEY"]
        : ["OPENROUTER_API_KEY"]),
      ...(config.extensionSecrets ?? []).map((name) => `FACTORY_EXT_${name}`),
    ];
    const missing: string[] = [];
    for (const name of required) {
      if (!present(yield* optional(name))) {
        missing.push(name);
      }
    }
    if (missing.length) {
      throw new Error(`Missing deployment settings: ${missing.join(", ")}`);
    }

    const { operator, clientId, clientSecret, integrationToken, login } =
      yield* signInSettings;
    const appId = yield* Config.String("GITHUB_APP_ID").pipe(
      Config.withDefault("")
    );
    const privateKey = yield* optional("GITHUB_APP_PRIVATE_KEY");
    if (Boolean(appId) !== present(privateKey)) {
      throw new Error(
        "Supply GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY together, or use the setup wizard."
      );
    }
    const encryptionKey = yield* optional("FACTORY_ENCRYPTION_KEY");
    if (
      (!appId || !present(integrationToken)) &&
      (!login || Redacted.value(encryptionKey).trim().length < 32)
    ) {
      throw new Error(
        "Setup needs sign-in and a stable FACTORY_ENCRYPTION_KEY of at least 32 characters. For webhooks only, supply both the GitHub App and the integration token."
      );
    }
    return {
      route,
      operator,
      clientId,
      clientSecret,
      encryptionKey,
      integrationToken,
      appId,
      privateKey,
    };
  });

// Check before registering webhooks. A typo could otherwise send deliveries to another account.
const checkWorkerHost = ({
  domain,
  workersSubdomain,
}: ReturnType<typeof deployment>) =>
  Effect.gen(function* checkHost() {
    const id = yield* Config.String("CLOUDFLARE_ACCOUNT_ID");
    const token = yield* Config.Redacted("CLOUDFLARE_API_TOKEN");
    const read = (path: string) =>
      Effect.gen(function* readHost() {
        const response = yield* Effect.tryPromise(() =>
          fetch(`https://api.cloudflare.com/client/v4/${path}`, {
            headers: { authorization: `Bearer ${Redacted.value(token)}` },
            redirect: "manual",
            signal: AbortSignal.timeout(10_000),
          })
        );
        if (!response.ok) {
          throw new Error(
            `Cannot check the Worker hostname in Cloudflare (HTTP ${response.status}).`
          );
        }
        return yield* Effect.tryPromise(() => response.json());
      });
    if (domain !== undefined) {
      const zones = z.object({
        result: z.array(
          z.object({ name: z.string(), account: z.object({ id: z.string() }) })
        ),
      });
      // Check exact names, including delegated subzones, before sending issues to this host.
      const parts = domain.split(".");
      while (parts.length > 1) {
        const name = parts.join(".");
        const { result } = zones.parse(
          yield* read(`zones?account.id=${id}&name=${name}&status=active`)
        );
        if (
          result.some((zone) => zone.account.id === id && zone.name === name)
        ) {
          return;
        }
        parts.shift();
      }
      throw new Error(
        "productionDomain must belong to an active zone in the deploying Cloudflare account."
      );
    }
    const data = z
      .object({ result: z.object({ subdomain: z.string() }) })
      .parse(yield* read(`accounts/${id}/workers/subdomain`));
    if (data.result.subdomain !== workersSubdomain) {
      throw new Error(
        "workersSubdomain must match the deploying Cloudflare account."
      );
    }
  });

export const checkStageAccess = (
  target: ReturnType<typeof deployment>,
  token: Redacted.Redacted
) =>
  Effect.gen(function* checkAccess() {
    const { config, stage, projects, telemetryProject } = target;
    if (stage !== "prod") {
      yield* checkPreviewCleanup(config.sentryOrg);
    }
    yield* checkWorkerHost(target);
    // sentry-manual: operator-evidence
    yield* checkTelemetryProject(config.sentryOrg, telemetryProject);
    // sentry-manual-end
    // sentry-manual: factory-sign-in
    const baseUrl = yield* Config.String("SENTRY_API_BASE_URL").pipe(
      Config.withDefault(DEFAULT_SENTRY_API_BASE_URL)
    );
    if (
      present(token) &&
      !(yield* Effect.tryPromise(() =>
        integrationCanAccess(
          baseUrl || DEFAULT_SENTRY_API_BASE_URL,
          Redacted.value(token),
          stage,
          config.sentryOrg,
          projects
        )
      ))
    ) {
      throw new Error(
        "SENTRY_INTERNAL_TOKEN must belong to an internal integration with this stage's scopes and project access."
      );
    }
    return baseUrl;
    // sentry-manual-end
  });
