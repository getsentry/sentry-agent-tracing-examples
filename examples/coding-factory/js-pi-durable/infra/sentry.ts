// Alchemy resources for the Sentry objects the factory owns (PRD 7.2): the `factory` team, the
// stage's internal integration, and one hand-off alert per watched project. They use the
// deploying person's token (SENTRY_AUTH_TOKEN), never the
// factory's own integration token.
import { Resource } from "alchemy";
import * as Provider from "alchemy/Provider";
import * as Config from "effect/Config";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { z } from "zod";

import { hasText } from "../src/core/text.ts";

const API = "https://sentry.io/api/0";

export class SentryProviderError extends Data.TaggedError(
  "SentryProviderError"
)<{
  readonly cause?: unknown;
  readonly message: string;
  readonly status?: number;
}> {}

const sentryToken = Config.Redacted("SENTRY_AUTH_TOKEN");

/** One Sentry API call with the deployer's token. `null` for a 404, so reads can say "gone". */
const request = <T>(
  schema: z.ZodType<T>,
  method: string,
  path: string,
  body?: unknown
) =>
  Effect.gen(function* sentryRequest() {
    const token = yield* sentryToken.pipe(
      Effect.mapError(
        (cause) =>
          new SentryProviderError({
            cause,
            message: "SENTRY_AUTH_TOKEN is not set",
          })
      )
    );
    const response = yield* Effect.tryPromise({
      try: () =>
        fetch(`${API}${path}`, {
          method,
          headers: {
            authorization: `Bearer ${Redacted.value(token)}`,
            ...(body === undefined
              ? {}
              : { "content-type": "application/json" }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
      catch: (cause) =>
        new SentryProviderError({
          cause,
          message: `${method} ${path}: ${String(cause)}`,
        }),
    });
    if (response.status === 404) {
      return null;
    }
    const text = yield* Effect.promise(() => response.text());
    if (!response.ok) {
      return yield* new SentryProviderError({
        status: response.status,
        message: `${method} ${path}: HTTP ${response.status} ${text.slice(0, 500)}`,
      });
    }
    return {
      data: yield* Effect.try({
        try: () => schema.parse(text ? JSON.parse(text) : undefined),
        catch: (cause) =>
          new SentryProviderError({
            message: `${method} ${path}: unexpected response`,
            cause,
          }),
      }),
      links: response.headers.get("link"),
    };
  });

export const call = <T>(
  schema: z.ZodType<T>,
  method: string,
  path: string,
  body?: unknown
) =>
  request(schema, method, path, body).pipe(
    Effect.map((response) => (response === null ? null : response.data))
  );

export const must = <T>(value: T | null, what: string) =>
  value === null
    ? Effect.fail(new SentryProviderError({ message: `${what} not found` }))
    : Effect.succeed(value);

// Creating a team and app needs less access than deleting them. Check the
// deployer's effective permissions in this org before planning any resources.
export const checkPreviewCleanup = (org: string) =>
  Effect.gen(function* checkCleanup() {
    const organization = yield* call(
      z.object({ access: z.array(z.string()) }),
      "GET",
      `/organizations/${org}/`
    ).pipe(Effect.flatMap((found) => must(found, `organization ${org}`)));
    const missing = ["org:admin", "team:admin"].filter(
      (scope) => !organization.access.includes(scope)
    );
    if (missing.length) {
      yield* new SentryProviderError({
        message: `Cannot clean up a preview in ${org}. The deployer's SENTRY_AUTH_TOKEN needs ${missing.join(" and ")}. Leave the Worker and checker tokens read-only.`,
      });
    }
  });

// ---------------------------------------------------------------------------------------
// The `factory` team: assigning an issue to it hands the issue to the factory (PRD 12.7).

export interface SentryTeamProps {
  readonly org: string;
  readonly slug: string;
  /** Projects the team gets access to, so issues there can be assigned to it. */
  readonly projects: readonly string[];
}

export type SentryTeamResource = Resource<
  "Factory.SentryTeam",
  SentryTeamProps,
  {
    teamId: string;
    slug: string;
    /** False when the team existed before; destroy then leaves it. */
    created: boolean;
  }
>;
export const SentryTeam = Resource<SentryTeamResource>("Factory.SentryTeam");

export const SentryTeamProvider = () =>
  Provider.succeed(SentryTeam, {
    read: ({ olds, output }) =>
      call(
        z.object({ id: z.string(), slug: z.string() }),
        "GET",
        `/teams/${olds.org}/${olds.slug}/`
      ).pipe(
        Effect.map((team) =>
          team && output
            ? { ...output, teamId: team.id, slug: team.slug }
            : undefined
        )
      ),
    reconcile: ({ news, olds, output }) =>
      Effect.gen(function* reconcileTeam() {
        let team = yield* call(
          z.object({ id: z.string(), slug: z.string() }),
          "GET",
          `/teams/${news.org}/${news.slug}/`
        );
        // State saved before `created` existed doesn't say, so treat the team as not ours.
        let created = output?.created ?? false;
        if (!team) {
          created = true;
          team = yield* call(
            z.object({ id: z.string(), slug: z.string() }),
            "POST",
            `/organizations/${news.org}/teams/`,
            {
              slug: news.slug,
              name: news.slug,
            }
          ).pipe(Effect.flatMap((value) => must(value, "new team")));
        }
        for (const project of news.projects) {
          yield* call(
            z.unknown(),
            "POST",
            `/projects/${news.org}/${project}/teams/${news.slug}/`
          );
        }
        for (const project of olds?.projects ?? []) {
          if (!news.projects.includes(project)) {
            yield* call(
              z.unknown(),
              "DELETE",
              `/projects/${news.org}/${project}/teams/${news.slug}/`
            );
          }
        }
        return { teamId: team.id, slug: team.slug, created };
      }),
    // A team that existed before the stage is left as it is, project access included.
    delete: ({ olds, output }) =>
      output.created
        ? call(z.unknown(), "DELETE", `/teams/${olds.org}/${olds.slug}/`).pipe(
            Effect.asVoid
          )
        : Effect.void,
  });

// ---------------------------------------------------------------------------------------
// The stage's internal integration: it signs the webhooks the Worker receives, and the
// hand-off alert's action points at it. Its token can't be read through the API with an
// `org:write` token, so it is copied once from Sentry's UI into SENTRY_INTERNAL_TOKEN.

export interface SentryIntegrationProps {
  // sentry-manual: factory-sign-in
  readonly readOnly: boolean;
  // sentry-manual-end
  readonly org: string;
  readonly name: string;
  readonly webhookUrl: string;
}

export type SentryIntegrationResource = Resource<
  "Factory.SentryIntegration",
  SentryIntegrationProps,
  { slug: string; sentryAppId: string; clientSecret: Redacted.Redacted }
>;
export const SentryIntegration = Resource<SentryIntegrationResource>(
  "Factory.SentryIntegration"
);

/** What the factory's integration subscribes to and may do (PRD 5.3). */
const INTEGRATION_SETTINGS = {
  isInternal: true,
  isAlertable: true,
  verifyInstall: false,
  events: ["issue", "comment"],
  scopes: [
    "project:read",
    "event:read",
    "event:write",
    "org:read",
    "member:read",
    "team:read",
  ],
  schema: {},
};

const SentryAppBody = z.object({
  slug: z.string(),
  name: z.string(),
  clientSecret: z.string().nullish(),
});

/**
 * Sentry shows an integration's client secret only for a while after it is created. The
 * secret is kept in Alchemy's (encrypted) state; when there is none to keep, as when a stage
 * adopts its integration by name, it is rotated, which an `org:write` token may do.
 */
const integrationAttributes = (
  org: string,
  slug: string,
  known?: Redacted.Redacted
) =>
  Effect.gen(function* readIntegration() {
    const app = yield* call(SentryAppBody, "GET", `/sentry-apps/${slug}/`);
    if (!app) {
      return null;
    }
    const installations = yield* call(
      z.array(
        z.object({
          app: z.object({ slug: z.string(), sentryAppId: z.number() }),
        })
      ),
      "GET",
      `/organizations/${org}/sentry-app-installations/`
    );
    const installation = (installations ?? []).find(
      (found) => found.app.slug === slug
    );
    if (!installation) {
      return yield* new SentryProviderError({
        message: `integration ${slug} is not installed in ${org}`,
      });
    }
    let secret = hasText(app.clientSecret)
      ? Redacted.make(app.clientSecret)
      : known;
    if (!secret) {
      const rotated = yield* call(
        z.object({ clientSecret: z.string() }),
        "POST",
        `/sentry-apps/${slug}/rotate-secret/`
      ).pipe(Effect.flatMap((body) => must(body, `secret of ${slug}`)));
      secret = Redacted.make(rotated.clientSecret);
    }
    return {
      slug,
      sentryAppId: String(installation.app.sentryAppId),
      clientSecret: secret,
    };
  });

// If the deployer lost delete access, stop deliveries but fail destroy so
// Alchemy keeps the slug for a retry. A 404 already counts as gone.
export const deleteIntegration = (slug: string) => {
  const path = `/sentry-apps/${slug}/`;
  return call(z.unknown(), "DELETE", path).pipe(
    Effect.catchTag("SentryProviderError", (failure) =>
      Effect.gen(function* deleteApp() {
        if (failure.status !== 403) {
          return yield* failure;
        }
        const disabled = yield* call(z.unknown(), "PUT", path, {
          events: [],
          isAlertable: false,
          webhookUrl: "",
        });
        if (disabled === null) {
          return null;
        }
        return yield* new SentryProviderError({
          message: `Disabled ${slug}. Retry destroy with org:admin to delete it.`,
        });
      })
    ),
    Effect.asVoid
  );
};

export const SentryIntegrationProvider = () =>
  Provider.succeed(SentryIntegration, {
    read: ({ olds, output }) =>
      output
        ? integrationAttributes(
            olds.org,
            output.slug,
            output.clientSecret
          ).pipe(Effect.map((app) => app ?? undefined))
        : Effect.succeed(output),
    reconcile: ({ news, output }) =>
      Effect.gen(function* reconcileIntegration() {
        // sentry-manual: factory-sign-in
        const settings = {
          ...INTEGRATION_SETTINGS,
          scopes: INTEGRATION_SETTINGS.scopes.filter(
            (scope) => !news.readOnly || scope !== "event:write"
          ),
          name: news.name,
          webhookUrl: news.webhookUrl,
        };
        // sentry-manual-end
        let slug = output?.slug;
        if (!hasText(slug)) {
          // Integrations can't be deleted with an `org:write` token, so a stage redeployed
          // after its state was lost adopts its integration by name instead of adding another.
          const apps =
            (yield* call(
              z.array(SentryAppBody),
              "GET",
              `/organizations/${news.org}/sentry-apps/`
            )) ?? [];
          slug = apps.find((app) => app.name === news.name)?.slug;
        }
        if (hasText(slug)) {
          yield* call(z.unknown(), "PUT", `/sentry-apps/${slug}/`, settings);
        } else {
          const created = yield* call(SentryAppBody, "POST", `/sentry-apps/`, {
            ...settings,
            organization: news.org,
          }).pipe(Effect.flatMap((app) => must(app, "new integration")));
          ({ slug } = created);
        }
        const attributes = yield* integrationAttributes(
          news.org,
          slug,
          output?.slug === slug ? output.clientSecret : undefined
        );
        return yield* must(attributes, `integration ${slug}`);
      }),
    delete: ({ output }) => deleteIntegration(output.slug),
  });

// ---------------------------------------------------------------------------------------
// One hand-off alert per watched project (PRD 7.2): on a new or regressed issue from the
// chosen monitors that passes the filter, Sentry notifies the integration.

// sentry-manual: monitor-evidence
const DetectorSchema = z.object({ id: z.string(), name: z.string() });
export const projectDetectors = <T>(
  org: string,
  projectId: string,
  schema: z.ZodType<T>
) =>
  Effect.gen(function* listProjectDetectors() {
    const items: T[] = [];
    const params = new URLSearchParams({ project: projectId, per_page: "100" });
    for (;;) {
      const page = yield* request(
        z.array(schema),
        "GET",
        `/organizations/${org}/detectors/?${params.toString()}`
      );
      if (!page) {
        return yield* new SentryProviderError({
          message: `Cannot list detectors for project ${projectId}`,
        });
      }
      items.push(...page.data);
      const next = page.links
        ?.split(",")
        .find(
          (link) =>
            link.includes('rel="next"') && link.includes('results="true"')
        );
      const cursor = next?.match(/cursor="(?<cursor>[^"]+)"/u)?.groups?.cursor;
      if (!hasText(cursor)) {
        break;
      }
      params.set("cursor", cursor);
    }
    return items;
  });

const findProject = (org: string, project: string) =>
  call(
    z.object({ id: z.string() }),
    "GET",
    `/projects/${org}/${project}/`
  ).pipe(Effect.flatMap((found) => must(found, `project ${project}`)));

// sentry-manual: operator-evidence
export const checkTelemetryProject = (org: string, project: string) =>
  Effect.gen(function* checkDestination() {
    const dsn = Redacted.value(yield* Config.Redacted("SENTRY_DSN"));
    const { id } = yield* findProject(org, project);
    const url = URL.canParse(dsn) ? new URL(dsn) : undefined;
    if (
      url?.protocol !== "https:" ||
      !url.username ||
      url.pathname !== `/${id}`
    ) {
      throw new Error(
        `Use the HTTPS SENTRY_DSN from ${org}/${project} (project ${id}).`
      );
    }
  });
// sentry-manual-end

// Resolve during planning, including when the workflow was already provisioned.
// Passing the resolved IDs to Alchemy also detects a monitor recreated under the same name.
export const resolveMonitors = (
  org: string,
  project: string,
  names: readonly string[]
) =>
  Effect.gen(function* resolveDetectors() {
    const { id: projectId } = yield* findProject(org, project);
    const detectorIds: string[] = [];
    if (!names.length) {
      return { projectId, detectorIds };
    }
    const detectors = yield* projectDetectors(org, projectId, DetectorSchema);
    for (const name of names) {
      const matches = detectors.filter((detector) => detector.name === name);
      const [match] = matches;
      if (matches.length !== 1 || !match) {
        return yield* new SentryProviderError({
          message: `Expected one monitor called "${name}" in ${project}, found ${matches.length}. Check takeIssuesFrom.`,
        });
      }
      detectorIds.push(match.id);
    }
    return { projectId, detectorIds };
  });
// sentry-manual-end

export interface HandoffAlertProps {
  readonly org: string;
  readonly name: string;
  readonly project: string;
  readonly sentryAppId: string;
  readonly projectId: string;
  readonly detectorIds: readonly string[];
  readonly seenAtLeast: number;
  readonly within: "1 hour" | "1 day";
}

export type HandoffAlertResource = Resource<
  "Factory.SentryHandoffAlert",
  HandoffAlertProps,
  { workflowId: string; projectId: string }
>;
export const HandoffAlert = Resource<HandoffAlertResource>(
  "Factory.SentryHandoffAlert"
);

const workflowBody = (props: HandoffAlertProps) => ({
  name: props.name,
  enabled: true,
  environment: null,
  detectorIds: props.detectorIds,
  config: { frequency: 0 },
  triggers: {
    logicType: "any-short",
    conditions: [
      { type: "first_seen_event", comparison: true, conditionResult: true },
      { type: "regression_event", comparison: true, conditionResult: true },
    ],
  },
  actionFilters: [
    {
      logicType: "all",
      conditions:
        props.seenAtLeast > 1
          ? [
              {
                // "More than value events in interval": seen at least N times is more than N - 1.
                type: "event_frequency_count",
                comparison: {
                  interval: props.within === "1 day" ? "1d" : "1h",
                  value: props.seenAtLeast - 1,
                },
                conditionResult: true,
              },
            ]
          : [],
      actions: [
        {
          type: "sentry_app",
          config: {
            targetType: "sentry_app",
            targetIdentifier: props.sentryAppId,
          },
          data: {},
        },
      ],
    },
  ],
});

export const HandoffAlertProvider = () =>
  Provider.succeed(HandoffAlert, {
    read: ({ olds, output }) =>
      output
        ? call(
            z.object({ id: z.string() }),
            "GET",
            `/organizations/${olds.org}/workflows/${output.workflowId}/`
          ).pipe(Effect.map((found) => (found ? output : undefined)))
        : Effect.succeed(output),
    reconcile: ({ news, output }) =>
      Effect.gen(function* reconcileHandoff() {
        const body = workflowBody(news);
        // A deploy that stopped after creating the alert has no id saved, so look for it by name.
        const workflowId = output?.workflowId ?? (yield* findWorkflow(news));
        const existing = hasText(workflowId)
          ? yield* call(
              z.object({ id: z.string() }),
              "PUT",
              `/organizations/${news.org}/workflows/${workflowId}/`,
              body
            )
          : null;
        const workflow =
          existing ??
          (yield* call(
            z.object({ id: z.string() }),
            "POST",
            `/organizations/${news.org}/workflows/`,
            body
          ).pipe(Effect.flatMap((created) => must(created, "new workflow"))));
        return { workflowId: workflow.id, projectId: news.projectId };
      }),
    delete: ({ olds, output }) =>
      call(
        z.unknown(),
        "DELETE",
        `/organizations/${olds.org}/workflows/${output.workflowId}/`
      ).pipe(Effect.asVoid),
  });

const findWorkflow = (props: HandoffAlertProps) =>
  call(
    z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        detectorIds: z.array(z.string()),
      })
    ),
    "GET",
    `/organizations/${props.org}/workflows/?project=${props.projectId}&query=${encodeURIComponent(`name:"${props.name}"`)}`
  ).pipe(
    Effect.map(
      (found) =>
        (found ?? []).find(
          (workflow) =>
            workflow.name === props.name &&
            workflow.detectorIds.some((id) => props.detectorIds.includes(id))
        )?.id
    )
  );

/** The providers for every Sentry resource above. */
export const sentryProviders = () =>
  Layer.mergeAll(
    SentryTeamProvider(),
    SentryIntegrationProvider(),
    HandoffAlertProvider()
  );
