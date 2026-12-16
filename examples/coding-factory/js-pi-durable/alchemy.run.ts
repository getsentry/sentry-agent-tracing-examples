import * as Cloudflare from "@alchemy.run/cloudflare";
// The factory's stack (PRD 5.2): the Worker with its Durable Objects on Cloudflare, and the
// Sentry objects the factory owns. Deploy with `pnpm stage:deploy --stage <prod|pr-N>`.
import * as Alchemy from "alchemy";
import * as Output from "alchemy/Output";
import { passphraseEncryption } from "alchemy/State/PassphraseEncryption";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

import factory, { factoryReview } from "./factory.config.ts";
import { GitHubWebhooks, GitHubWebhooksProvider } from "./infra/github.ts";
import { r2State } from "./infra/r2-state.ts";
import {
  checkPreviewCleanup,
  HandoffAlert,
  resolveMonitors,
  SentryIntegration,
  SentryTeam,
  sentryProviders,
} from "./infra/sentry.ts";
import { HANDOFF_ALERT_PREFIX } from "./src/adapters/sentry-webhooks.ts";
import { githubRepositories } from "./src/core/factory-config.ts";
import { DEFAULT_MODEL_BASE_URL } from "./src/core/factory-env.ts";

/** The Sentry Internal account's workers.dev subdomain, where the Worker is served. */
const WORKERS_DEV_SUBDOMAIN = "sentry-internal";
/** Where `prod` serves; the `sentry.new` zone is in the Sentry Internal Cloudflare account. */
const PROD_DOMAIN = "factory.sentry.new";

/** The ticket sandbox: git, Node and pi-env's daemon (container/Dockerfile), one per Sandbox object. */
export const SandboxImage = Cloudflare.Container("SandboxImage", {
  schedulingPolicy: "durable_object",
  context: `${import.meta.dirname}/container`,
});

const modelKey = (name: string) =>
  Config.Redacted(name).pipe(
    Effect.map((key) => {
      if (!Redacted.value(key).trim()) {
        throw new Error(`${name} is empty`);
      }
      return key;
    })
  );

export const Factory = Effect.gen(function* deployFactory() {
  const stage = yield* Alchemy.Stage;
  // Preview alerts must not spend a second ticket budget on production failures.
  const config =
    stage === "prod"
      ? factory
      : {
          ...factory,
          loops: Object.fromEntries(
            Object.entries(factory.loops).filter(
              ([, loop]) => loop.source !== factoryReview.source
            )
          ),
        };
  /** Every Sentry project any loop watches. */
  const watchedProjects = [
    ...new Set(
      Object.values(config.loops).flatMap((loop) =>
        loop.source.kind === "sentry" ? loop.source.projects : []
      )
    ),
  ];

  const directStage = yield* Config.String("FACTORY_DIRECT_STAGE").pipe(
    Config.withDefault("")
  );
  if (directStage && directStage !== stage) {
    return yield* Effect.die(
      new Error(
        "FACTORY_DIRECT_STAGE must match --stage. Clear it to deploy with OpenRouter."
      )
    );
  }
  const route = directStage ? "direct" : "openrouter";

  const modelBindings: Record<string, string | Redacted.Redacted> =
    route === "direct"
      ? {
          ANTHROPIC_API_KEY: yield* modelKey("ANTHROPIC_API_KEY"),
          OPENAI_API_KEY: yield* modelKey("OPENAI_API_KEY"),
        }
      : {
          OPENROUTER_API_KEY: yield* modelKey("OPENROUTER_API_KEY"),
          MODEL_BASE_URL: yield* Config.String("MODEL_BASE_URL").pipe(
            Config.withDefault(DEFAULT_MODEL_BASE_URL)
          ),
        };
  if (stage !== "prod") {
    yield* checkPreviewCleanup(config.sentryOrg).pipe(Effect.orDie);
  }
  const workerName = `coding-factory-${stage}`;
  // `prod` lives at a fixed custom domain; a preview stage per pull request keeps its
  // workers.dev address and is destroyed when the pull request merges.
  const domain = stage === "prod" ? PROD_DOMAIN : undefined;
  // The integration needs the Worker's URL and the Worker needs the integration's secret, so
  // the URL comes from the Worker's fixed name rather than from the deployed Worker.
  const host = domain ?? `${workerName}.${WORKERS_DEV_SUBDOMAIN}.workers.dev`;
  const webhookUrl = `https://${host}/api/webhooks/sentry`;
  // `prod` takes issues assigned to `factory`; a preview stage has its own team, so assigning
  // an issue to hand it to `prod` doesn't start a rehearsal too.
  const teamSlug = stage === "prod" ? "factory" : `factory-${stage}`;

  // sentry-manual: factory-sign-in
  const operator = yield* Config.String("FACTORY_OPERATOR_ID").pipe(
    Config.withDefault("")
  );
  const clientId = yield* Config.String("SENTRY_OAUTH_CLIENT_ID").pipe(
    Config.withDefault("")
  );
  const clientSecret = yield* Config.Redacted(
    "SENTRY_OAUTH_CLIENT_SECRET"
  ).pipe(Config.withDefault(Redacted.make("")));
  if (
    Boolean(operator) !== Boolean(clientId) ||
    Boolean(clientId) !== Boolean(Redacted.value(clientSecret))
  ) {
    return yield* Effect.die(
      new Error(
        "Set FACTORY_OPERATOR_ID, SENTRY_OAUTH_CLIENT_ID and SENTRY_OAUTH_CLIENT_SECRET together to enable sign-in."
      )
    );
  }
  // sentry-manual-end

  const team = yield* SentryTeam("FactoryTeam", {
    org: config.sentryOrg,
    slug: teamSlug,
    projects: watchedProjects,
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
    repos: [...githubRepositories(config)],
    url: `https://${host}/api/webhooks/github`,
  });

  const projectIds: {
    readonly slug: string;
    readonly id: Output.Output<string>;
  }[] = [];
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
      const alert = yield* HandoffAlert(`Handoff-${loopName}-${project}`, {
        org: config.sentryOrg,
        name: `${HANDOFF_ALERT_PREFIX} ${stage}`,
        project,
        sentryAppId: integration.sentryAppId,
        ...monitors,
        seenAtLeast: loop.source.only.seenAtLeast,
        within: loop.source.only.within,
      });
      projectIds.push({ slug: project, id: alert.projectId });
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
      FACTORY_ORIGIN: `https://${host}`,
      FACTORY_OPERATOR_ID: operator,
      FACTORY_ENCRYPTION_KEY: Config.Redacted("FACTORY_ENCRYPTION_KEY").pipe(
        Config.withDefault(Redacted.make(""))
      ),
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
      SENTRY_INTERNAL_TOKEN: Config.Redacted("SENTRY_INTERNAL_TOKEN").pipe(
        Config.withDefault(Redacted.make(""))
      ),
      SENTRY_API_BASE_URL: Config.String("SENTRY_API_BASE_URL").pipe(
        Config.withDefault("https://sentry.io/api/0")
      ),
      // `{ "<project id>": "<slug>" }`: the hand-off alert's webhook names its project by id.
      FACTORY_PROJECTS: Output.all(
        ...projectIds.map((project) => project.id)
      ).pipe(
        Output.map((ids: string[]) =>
          JSON.stringify(
            Object.fromEntries(ids.map((id, i) => [id, projectIds[i]?.slug]))
          )
        )
      ),
      // An existing App can be shared by previews without exporting keys from the wizard.
      GITHUB_APP_ID: Config.String("GITHUB_APP_ID").pipe(
        Config.withDefault("")
      ),
      GITHUB_APP_PRIVATE_KEY: Config.Redacted("GITHUB_APP_PRIVATE_KEY").pipe(
        Config.withDefault(Redacted.make(""))
      ),
      GITHUB_API_BASE_URL: Config.String("GITHUB_API_BASE_URL").pipe(
        Config.withDefault("https://api.github.com")
      ),
      GITHUB_WEBHOOK_SECRET: gitHubWebhooks.secret,
      FACTORY_TEAM_SLUG: team.slug,
      FACTORY_STAGE: stage,
    },
  });

  return { url: website.url, webhookUrl, integration: integration.slug };
});

export default Alchemy.Stack(
  "CodingFactory",
  {
    providers: Layer.mergeAll(
      Cloudflare.providers(),
      sentryProviders(),
      GitHubWebhooksProvider()
    ),
    // Alchemy state lives in an R2 bucket in the Sentry Internal account, its secrets sealed
    // with ALCHEMY_STATE_PASSPHRASE (infra/r2-state.ts says why not Alchemy's Cloudflare store).
    state: r2State({ bucket: "coding-factory-alchemy-state" }).pipe(
      Layer.provide(passphraseEncryption().pipe(Layer.orDie))
    ),
  },
  Factory
);
