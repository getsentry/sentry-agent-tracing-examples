import type { FactoryStage } from "./factory-types.ts";
import { hasText } from "./text.ts";

/** Default OpenRouter API base URL when MODEL_BASE_URL is unset. */
export const DEFAULT_MODEL_BASE_URL = "https://openrouter.ai/api/v1";

/** Default Sentry REST API base URL when SENTRY_API_BASE_URL is unset. */
export const DEFAULT_SENTRY_API_BASE_URL = "https://sentry.io/api/0";

/** Default GitHub REST API base URL when GITHUB_API_BASE_URL is unset. */
export const DEFAULT_GITHUB_API_BASE_URL = "https://api.github.com";

const PREVIEW_STAGE_PATTERN = /^pr-(?<number>\d+)$/u;

export const parseFactoryStage = (raw: string | undefined): FactoryStage => {
  const trimmed = raw?.trim();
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
