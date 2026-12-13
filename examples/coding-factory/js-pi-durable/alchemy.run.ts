// The factory's stack (PRD 5.2): the Worker with its Durable Objects on Cloudflare, and the
// Sentry objects the factory owns. Deploy with `pnpm stage:deploy --stage <prod|pr-N>`.
import * as Alchemy from "alchemy";
import * as Output from "alchemy/Output";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { passphraseEncryption } from "alchemy/State/PassphraseEncryption";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import config from "./factory.config.ts";
import { GitHubWebhooks, GitHubWebhooksProvider } from "./infra/github.ts";
import { r2State } from "./infra/r2-state.ts";
import { checkPreviewCleanup, FactoryLogin, HandoffAlert, SentryIntegration, SentryTeam, sentryProviders } from "./infra/sentry.ts";
import { HANDOFF_ALERT_PREFIX } from "./src/adapters/sentry-webhooks.ts";

/** The Sentry Internal account's workers.dev subdomain, where the Worker is served. */
const WORKERS_DEV_SUBDOMAIN = "sentry-internal";
/** Where `prod` serves; the `sentry.new` zone is in the Sentry Internal Cloudflare account. */
const PROD_DOMAIN = "factory.sentry.new";

/** Every Sentry project any loop watches. */
const watchedProjects = [...new Set(Object.values(config.loops).flatMap((loop) => loop.source.projects))];

/** Every repository any loop may change. */
const factoryRepos = [...new Set(Object.values(config.loops).flatMap((loop) => loop.forge.repos ?? []))];

/** The ticket sandbox: git, Node and pi-env's daemon (container/Dockerfile), one per Sandbox object. */
export const SandboxImage = Cloudflare.Container("SandboxImage", {
  schedulingPolicy: "durable_object",
  context: `${import.meta.dirname}/container`,
});

export const Factory = Effect.gen(function* () {
  const stage = yield* Alchemy.Stage;
  if (stage !== "prod") yield* checkPreviewCleanup(config.sentryOrg).pipe(Effect.orDie);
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

  const team = yield* SentryTeam("FactoryTeam", { org: config.sentryOrg, slug: teamSlug, projects: watchedProjects });
  const integration = yield* SentryIntegration("Integration", {
    org: config.sentryOrg,
    name: `coding-factory ${stage}`,
    webhookUrl,
  });

  const gitHubWebhooks = yield* GitHubWebhooks("GitHubWebhooks", {
    repos: factoryRepos,
    url: `https://${host}/api/webhooks/github`,
  });

  const projectIds: { readonly slug: string; readonly id: Output.Output<string> }[] = [];
  for (const [loopName, loop] of Object.entries(config.loops)) {
    for (const project of loop.source.projects) {
      const alert = yield* HandoffAlert(`Handoff-${loopName}-${project}`, {
        org: config.sentryOrg,
        name: `${HANDOFF_ALERT_PREFIX} ${stage}`,
        project,
        sentryAppId: integration.sentryAppId,
        monitors: loop.source.takeIssuesFrom,
        seenAtLeast: loop.source.only.seenAtLeast,
        within: loop.source.only.within,
      });
      projectIds.push({ slug: project, id: alert.projectId });
    }
  }

  // sentry-manual: factory-sign-in
  const operator = yield* Config.String("FACTORY_OPERATOR_ID").pipe(Config.withDefault(""));
  // Some Sentry deployments allow OAuth client registration only in Account Settings.
  const clientId = yield* Config.String("SENTRY_OAUTH_CLIENT_ID").pipe(Config.withDefault(""));
  const clientSecret = yield* Config.Redacted("SENTRY_OAUTH_CLIENT_SECRET").pipe(Config.withDefault(Redacted.make("")));
  if (Boolean(clientId) !== Boolean(Redacted.value(clientSecret))) {
    return yield* Effect.die(new Error("Supply both SENTRY_OAUTH_CLIENT_ID and SENTRY_OAUTH_CLIENT_SECRET, or neither."));
  }
  const login = operator && !clientId
    ? yield* FactoryLogin("Login", { name: `Coding factory (${stage})`, origin: `https://${host}` })
    : undefined;

  const website = yield* Cloudflare.Website.EffectUI("Factory", {
    name: workerName,
    domain,
    main: "src/worker.ts",
    assets: { runWorkerFirst: ["/api/*"] },
    env: {
      SETUP: Cloudflare.DurableObject("SetupObject"),
      FACTORY_ORIGIN: `https://${host}`,
      FACTORY_OPERATOR_ID: operator,
      FACTORY_ENCRYPTION_KEY: Config.Redacted("FACTORY_ENCRYPTION_KEY").pipe(Config.withDefault(Redacted.make(""))),
      // sentry-manual: factory-sign-in
      SENTRY_OAUTH_CLIENT_ID: login?.clientId ?? clientId,
      SENTRY_OAUTH_CLIENT_SECRET: login?.clientSecret ?? clientSecret,
      SENTRY_INTEGRATION_SLUG: integration.slug,
      TICKET: Cloudflare.DurableObject("TicketObject"),
      CAPACITY: Cloudflare.DurableObject("CapacityObject"),
      INBOX: Cloudflare.DurableObject("IssueInboxObject"),
      TRIAGER: Cloudflare.DurableObject("TriagerAgent"),
      FIXER: Cloudflare.DurableObject("FixerAgent"),
      REVIEWER: Cloudflare.DurableObject("ReviewerAgent"),
      SANDBOX: Cloudflare.DurableObject("SandboxObject", { containers: [SandboxImage] }),
      OPENROUTER_API_KEY: Config.Redacted("OPENROUTER_API_KEY"),
      MODEL_BASE_URL: Config.String("MODEL_BASE_URL").pipe(Config.withDefault("https://openrouter.ai/api/v1")),
      SENTRY_DSN: Config.Redacted("SENTRY_DSN"),
      SENTRY_WEBHOOK_SECRET: integration.clientSecret,
      // Deployment credentials take precedence over the wizard, so previews can share a read token.
      SENTRY_INTERNAL_TOKEN: Config.Redacted("SENTRY_INTERNAL_TOKEN").pipe(Config.withDefault(Redacted.make(""))),
      SENTRY_API_BASE_URL: Config.String("SENTRY_API_BASE_URL").pipe(Config.withDefault("https://sentry.io/api/0")),
      // `{ "<project id>": "<slug>" }`: the hand-off alert's webhook names its project by id.
      FACTORY_PROJECTS: Output.all(...projectIds.map((project) => project.id)).pipe(
        Output.map((ids: string[]) => JSON.stringify(Object.fromEntries(ids.map((id, i) => [id, projectIds[i]?.slug])))),
      ),
      // An existing App can be shared by previews without exporting keys from the wizard.
      GITHUB_APP_ID: Config.String("GITHUB_APP_ID").pipe(Config.withDefault("")),
      GITHUB_APP_PRIVATE_KEY: Config.Redacted("GITHUB_APP_PRIVATE_KEY").pipe(Config.withDefault(Redacted.make(""))),
      GITHUB_API_BASE_URL: Config.String("GITHUB_API_BASE_URL").pipe(Config.withDefault("https://api.github.com")),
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
    providers: Layer.mergeAll(Cloudflare.providers(), sentryProviders(), GitHubWebhooksProvider()),
    // Alchemy state lives in an R2 bucket in the Sentry Internal account, its secrets sealed
    // with ALCHEMY_STATE_PASSPHRASE (infra/r2-state.ts says why not Alchemy's Cloudflare store).
    state: r2State({ bucket: "coding-factory-alchemy-state" }).pipe(Layer.provide(passphraseEncryption().pipe(Layer.orDie))),
  },
  Factory,
);
