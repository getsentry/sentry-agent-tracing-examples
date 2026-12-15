import type { FactoryStage } from "./factory-types.ts";
import { hasText } from "./text.ts";

/** Default OpenRouter API base URL when MODEL_BASE_URL is unset. */
export const DEFAULT_MODEL_BASE_URL = "https://openrouter.ai/api/v1";

/** Default Sentry REST API base URL when SENTRY_API_BASE_URL is unset. */
export const DEFAULT_SENTRY_API_BASE_URL = "https://sentry.io/api/0";

/** Default GitHub REST API base URL when GITHUB_API_BASE_URL is unset. */
export const DEFAULT_GITHUB_API_BASE_URL = "https://api.github.com";

/** Typed view of every environment variable read by the factory worker and adapters. */
export interface FactoryEnv {
  readonly sentryDsn?: string;
  readonly openrouterApiKey?: string;
  readonly modelBaseUrl: string;
  readonly sentryApiBaseUrl: string;
  readonly sentryInternalToken?: string;
  readonly sentryWebhookSecret?: string;
  readonly githubApiBaseUrl: string;
  readonly githubAppId?: string;
  readonly githubAppPrivateKey?: string;
  readonly githubWebhookSecret?: string;
  readonly factoryStage: FactoryStage;
  readonly factoryEncryptionKey?: string;
}

const PREVIEW_STAGE_PATTERN = /^pr-(?<number>\d+)$/u;

const nonEmpty = (value: string | undefined): string | undefined => {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const parseFactoryStage = (raw: string | undefined): FactoryStage => {
  const trimmed = nonEmpty(raw);
  if (!hasText(trimmed) || trimmed === "prod") {
    return "prod";
  }
  const match = PREVIEW_STAGE_PATTERN.exec(trimmed);
  if (!match) {
    throw new Error(
      `Invalid factory stage: expected "prod" or "pr-<number>", received "${trimmed}"`
    );
  }
  return `pr-${Number(match.groups?.number)}`;
};

/** Reads and normalizes every factory environment variable declared in .env.example. */
export const readFactoryEnv = (
  source: Readonly<Record<string, string | undefined>>
): FactoryEnv => ({
  sentryDsn: nonEmpty(source.SENTRY_DSN),
  openrouterApiKey: nonEmpty(source.OPENROUTER_API_KEY),
  modelBaseUrl: nonEmpty(source.MODEL_BASE_URL) ?? DEFAULT_MODEL_BASE_URL,
  sentryApiBaseUrl:
    nonEmpty(source.SENTRY_API_BASE_URL) ?? DEFAULT_SENTRY_API_BASE_URL,
  sentryInternalToken: nonEmpty(source.SENTRY_INTERNAL_TOKEN),
  sentryWebhookSecret: nonEmpty(source.SENTRY_WEBHOOK_SECRET),
  githubApiBaseUrl:
    nonEmpty(source.GITHUB_API_BASE_URL) ?? DEFAULT_GITHUB_API_BASE_URL,
  githubAppId: nonEmpty(source.GITHUB_APP_ID),
  githubAppPrivateKey: nonEmpty(source.GITHUB_APP_PRIVATE_KEY),
  githubWebhookSecret: nonEmpty(source.GITHUB_WEBHOOK_SECRET),
  factoryStage: parseFactoryStage(source.FACTORY_STAGE),
  factoryEncryptionKey: nonEmpty(source.FACTORY_ENCRYPTION_KEY),
});
