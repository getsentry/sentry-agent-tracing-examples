// Alchemy resource for the GitHub webhooks a stage owns: one per repository its loops may
// change, all signed with one secret. Each stage has its own, so a preview stage gets its
// deliveries without `prod` passing them on. Uses the deploying person's token
// (GITHUB_DEPLOY_TOKEN, admin of those repositories), never the factory's GitHub App.
import { randomBytes } from "node:crypto";

import { Resource } from "alchemy";
import * as Provider from "alchemy/Provider";
import * as Config from "effect/Config";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { z } from "zod";

import { GITHUB_WEBHOOK_EVENTS } from "../src/adapters/github-webhooks.ts";

export class GitHubProviderError extends Data.TaggedError(
  "GitHubProviderError"
)<{ readonly cause?: unknown; readonly message: string }> {}

const call = <T>(
  schema: z.ZodType<T>,
  method: string,
  path: string,
  body?: unknown
) =>
  Effect.gen(function* githubRequest() {
    const token = yield* Config.Redacted("GITHUB_DEPLOY_TOKEN").pipe(
      Effect.mapError(
        (cause) =>
          new GitHubProviderError({
            cause,
            message: "GITHUB_DEPLOY_TOKEN is not set",
          })
      )
    );
    const response = yield* Effect.tryPromise({
      try: () =>
        fetch(`https://api.github.com${path}`, {
          method,
          headers: {
            accept: "application/vnd.github+json",
            authorization: `Bearer ${Redacted.value(token)}`,
            "user-agent": "coding-factory",
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
      catch: (cause) =>
        new GitHubProviderError({
          cause,
          message: `${method} ${path}: ${String(cause)}`,
        }),
    });
    if (response.status === 404) {
      return null;
    }
    const text = yield* Effect.promise(() => response.text());
    if (!response.ok) {
      return yield* new GitHubProviderError({
        message: `${method} ${path}: HTTP ${response.status} ${text.slice(0, 500)}`,
      });
    }
    return yield* Effect.try({
      try: () => schema.parse(text ? JSON.parse(text) : undefined),
      catch: (cause) =>
        new GitHubProviderError({
          cause,
          message: `${method} ${path}: unexpected response`,
        }),
    });
  });

export interface GitHubWebhooksProps {
  readonly repos: readonly string[];
  readonly url: string;
}

export type GitHubWebhooksResource = Resource<
  "Factory.GitHubWebhooks",
  GitHubWebhooksProps,
  {
    secret: Redacted.Redacted;
    /** Webhook id by repository. */
    hookIds: Record<string, number>;
  }
>;
export const GitHubWebhooks = Resource<GitHubWebhooksResource>(
  "Factory.GitHubWebhooks"
);

const Hook = z.object({
  id: z.number(),
  config: z.object({ url: z.string().optional() }),
});
export const GitHubWebhooksProvider = () =>
  Provider.succeed(GitHubWebhooks, {
    read: ({ output }) => Effect.succeed(output),
    reconcile: ({ news, output }) =>
      Effect.gen(function* reconcileWebhooks() {
        const secret =
          output?.secret ?? Redacted.make(randomBytes(32).toString("hex"));
        const body = {
          active: true,
          events: GITHUB_WEBHOOK_EVENTS,
          config: {
            url: news.url,
            content_type: "json",
            secret: Redacted.value(secret),
            insecure_ssl: "0",
          },
        };
        const hookIds: Record<string, number> = {};
        for (const repo of news.repos) {
          const hooks = yield* call(
            z.array(Hook),
            "GET",
            `/repos/${repo}/hooks?per_page=100`
          );
          if (!hooks) {
            return yield* new GitHubProviderError({
              message: `can't read the webhooks of ${repo}; the token must be its admin's`,
            });
          }
          const existing = hooks.find((hook) => hook.config.url === news.url);
          const hook = yield* existing
            ? call(Hook, "PATCH", `/repos/${repo}/hooks/${existing.id}`, body)
            : call(Hook, "POST", `/repos/${repo}/hooks`, {
                name: "web",
                ...body,
              });
          if (!hook) {
            return yield* new GitHubProviderError({
              message: `webhook of ${repo} not found`,
            });
          }
          hookIds[repo] = hook.id;
        }
        for (const [repo, id] of Object.entries(output?.hookIds ?? {})) {
          if (hookIds[repo] !== id) {
            yield* call(z.unknown(), "DELETE", `/repos/${repo}/hooks/${id}`);
          }
        }
        return { secret, hookIds };
      }),
    delete: ({ output }) =>
      Effect.all(
        Object.entries(output.hookIds).map(([repo, id]) =>
          call(z.unknown(), "DELETE", `/repos/${repo}/hooks/${id}`)
        ),
        { discard: true, concurrency: 1 }
      ),
  });
