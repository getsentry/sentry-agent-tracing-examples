import * as Cloudflare from "@alchemy.run/cloudflare";
// The factory's stack (PRD 5.2): the Worker with its Durable Objects on Cloudflare, and the
// Sentry objects the factory owns. Deploy with `pnpm stage:deploy --stage <prod|pr-N>`.
import * as Alchemy from "alchemy";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import { passphraseEncryption } from "alchemy/State/PassphraseEncryption";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Redacted from "effect/Redacted";

import factory, { hosting } from "./factory.config.ts";
import {
  deployment,
  stageCredentials,
  checkStageAccess,
} from "./infra/deployment.ts";
import { GitHubWebhooks, GitHubWebhooksProvider } from "./infra/github.ts";
import { r2State } from "./infra/r2-state.ts";
import {
  HandoffAlert,
  resolveMonitors,
  SentryIntegration,
  SentryTeam,
  sentryProviders,
} from "./infra/sentry.ts";
import { HANDOFF_ALERT_PREFIX } from "./src/adapters/sentry-webhooks.ts";
import type { ModelEnv } from "./src/agents/models.ts";
import { DEFAULT_MODEL_BASE_URL } from "./src/core/factory-env.ts";
import type { FactoryWorkerEnv } from "./src/runtime/worker-env.ts";

// Assets are supplied by Website and model secrets depend on the selected provider.
type WorkerBindings = Record<
  | Exclude<
      keyof FactoryWorkerEnv,
      "ASSETS" | keyof ModelEnv | `FACTORY_EXT_${string}`
    >
  | "FACTORY_MODEL_ROUTE",
  unknown
>;

/** The ticket sandbox: git, Node and pi-env's daemon (container/Dockerfile), one per Sandbox object. */
export const SandboxImage = Cloudflare.Container("SandboxImage", {
  schedulingPolicy: "durable_object",
  context: `${import.meta.dirname}/container`,
});

export const Factory = Effect.gen(function* deployFactory() {
  const target = deployment(factory, hosting, yield* Alchemy.Stage);
  const {
    config,
    stage,
    workerName,
    origin,
    domain,
    teamSlug,
    projects,
    repos,
  } = target;
  const {
    route,
    operator,
    clientId,
    clientSecret,
    integrationToken,
    appId,
    privateKey,
    encryptionKey,
  } = yield* stageCredentials(target);

  const modelBindings: Record<string, string | Redacted.Redacted> =
    route === "direct"
      ? {
          ANTHROPIC_API_KEY: yield* Config.Redacted("ANTHROPIC_API_KEY"),
          OPENAI_API_KEY: yield* Config.Redacted("OPENAI_API_KEY"),
        }
      : {
          OPENROUTER_API_KEY: yield* Config.Redacted("OPENROUTER_API_KEY"),
          MODEL_BASE_URL: yield* Config.String("MODEL_BASE_URL").pipe(
            Config.withDefault(DEFAULT_MODEL_BASE_URL)
          ),
        };
  // sentry-manual: factory-sign-in
  const sentryBaseUrl = yield* checkStageAccess(target, integrationToken).pipe(
    Effect.orDie
  );
  // sentry-manual-end
  const webhookUrl = `${origin}/api/webhooks/sentry`;
  const team = yield* SentryTeam("FactoryTeam", {
    org: config.sentryOrg,
    slug: teamSlug,
    projects,
  });
  const integration = yield* SentryIntegration("Integration", {
    org: config.sentryOrg,
    name: `coding-factory ${stage}`,
    webhookUrl,
    // sentry-manual: factory-sign-in
    readOnly: stage !== "prod",
    // sentry-manual-end
  });

  const gitHubWebhooks = yield* GitHubWebhooks("GitHubWebhooks", {
    repos,
    url: `${origin}/api/webhooks/github`,
  });

  const projectIds: Record<string, string> = {};
  for (const [loopName, loop] of Object.entries(config.loops)) {
    if (loop.source.kind !== "sentry") {
      continue;
    }
    for (const project of loop.source.projects) {
      // sentry-manual: monitor-evidence
      const monitors = yield* resolveMonitors(
        config.sentryOrg,
        project,
        loop.source.takeIssuesFrom
      ).pipe(Effect.orDie);
      // sentry-manual-end
      projectIds[monitors.projectId] = project;
      if (!monitors.detectorIds.length) {
        continue;
      }
      yield* HandoffAlert(`Handoff-${loopName}-${project}`, {
        org: config.sentryOrg,
        name: `${HANDOFF_ALERT_PREFIX} ${stage}`,
        project,
        sentryAppId: integration.sentryAppId,
        ...monitors,
        seenAtLeast: loop.source.only.seenAtLeast,
        within: loop.source.only.within,
      });
    }
  }

  const extensionBindings: Record<string, Redacted.Redacted> = {};
  for (const name of config.extensionSecrets ?? []) {
    const binding = `FACTORY_EXT_${name}`;
    extensionBindings[binding] = yield* Config.Redacted(binding);
  }

  const website = yield* Cloudflare.Website.EffectUI("Factory", {
    name: workerName,
    domain,
    main: "src/worker.ts",
    assets: { runWorkerFirst: ["/api/*"] },
    env: {
      SETUP: Cloudflare.DurableObject("SetupObject"),
      FACTORY_ORIGIN: origin,
      FACTORY_OPERATOR_ID: operator,
      FACTORY_ENCRYPTION_KEY: encryptionKey,
      // sentry-manual: factory-sign-in
      SENTRY_OAUTH_CLIENT_ID: clientId,
      SENTRY_OAUTH_CLIENT_SECRET: clientSecret,
      SENTRY_INTEGRATION_SLUG: integration.slug,
      // sentry-manual-end
      TICKET: Cloudflare.DurableObject("TicketObject"),
      CAPACITY: Cloudflare.DurableObject("CapacityObject"),
      INBOX: Cloudflare.DurableObject("IssueInboxObject"),
      TRIAGER: Cloudflare.DurableObject("TriagerAgent"),
      FIXER: Cloudflare.DurableObject("FixerAgent"),
      REVIEWER: Cloudflare.DurableObject("ReviewerAgent"),
      SANDBOX: Cloudflare.DurableObject("SandboxObject", {
        containers: [SandboxImage],
      }),
      FACTORY_MODEL_ROUTE: route,
      ...modelBindings,
      ...extensionBindings,
      SENTRY_DSN: Config.Redacted("SENTRY_DSN"),
      SENTRY_WEBHOOK_SECRET: integration.clientSecret,
      // Deployment credentials take precedence over the wizard, so previews can share a read token.
      SENTRY_INTERNAL_TOKEN: integrationToken,
      SENTRY_API_BASE_URL: sentryBaseUrl,
      // `{ "<project id>": "<slug>" }`: the hand-off alert's webhook names its project by id.
      FACTORY_PROJECTS: JSON.stringify(projectIds),
      GITHUB_APP_ID: appId,
      GITHUB_APP_PRIVATE_KEY: privateKey,
      GITHUB_API_BASE_URL: Config.String("GITHUB_API_BASE_URL").pipe(
        Config.withDefault("https://api.github.com")
      ),
      GITHUB_WEBHOOK_SECRET: gitHubWebhooks.secret,
      FACTORY_TEAM_SLUG: team.slug,
      FACTORY_STAGE: stage,
    } satisfies WorkerBindings,
    // The Worker's Durable Objects hold the tickets. Refuse a deploy that would delete them.
  }).pipe(RemovalPolicy.protect(stage === "prod"));

  return {
    url: origin,
    workerUrl: website.url,
    webhookUrl,
    integration: integration.slug,
  };
});

export default Alchemy.Stack(
  "CodingFactory",
  {
    providers: Layer.mergeAll(
      Cloudflare.providers(),
      sentryProviders(),
      GitHubWebhooksProvider()
    ),
    state: r2State({ bucket: hosting.stateBucket }).pipe(
      Layer.provide(passphraseEncryption().pipe(Layer.orDie))
    ),
  },
  Factory
);
