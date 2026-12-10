import {
  MICROS_PER_USD,
  asUsdMicros,
  type AgentRole,
  type UsdAmountString,
  type UsdMicros,
} from "./factory-types.ts";

/** Model account configuration (separate from individual agent model selection). */
export interface ModelProviderConfig {
  readonly kind: "openrouter";
  readonly baseUrlEnv: string;
  readonly dataCollection: "deny";
}

/** Optional per-agent model override in factory.config.ts. */
export interface AgentOverrideConfig {
  readonly model?: string;
  readonly fallbackModel?: string;
}

/** Cost, concurrency, and review limits enforced by the factory Capacity object. */
export interface FactoryRulesConfig {
  readonly reviewSlots: number;
  readonly dailySpend: UsdAmountString;
  readonly ticketBudget: UsdAmountString;
  readonly review: "ai-then-me";
}

/**
 * Where a loop's tickets come from: Sentry issues in these projects. Plain data, so both
 * `alchemy.run.ts` (which creates the hand-off alerts) and the Worker (which builds the
 * adapters) read the same config.
 */
export interface SentrySourceConfig {
  readonly kind: "sentry";
  /** Project slugs in the stage's Sentry org. */
  readonly projects: readonly string[];
  /** Monitors, by name, whose issues the hand-off alert sends to the factory. */
  readonly takeIssuesFrom: readonly string[];
  /** The hand-off alert's filter: an issue seen at least this often within this window. */
  readonly only: { readonly seenAtLeast: number; readonly within: "1 hour" | "1 day" };
}

/** Where a loop's code and PRs live. The repo is found from Sentry's code mappings unless listed. */
export interface GitHubForgeConfig {
  readonly kind: "github";
  readonly repos?: readonly string[];
}

/** Where a loop's code runs: pi-env's daemon in the stage's Cloudflare Container. */
export interface CloudflareSandboxConfig {
  readonly kind: "cloudflare-sandbox";
}

/** Configuration for one autonomous loop (e.g. Loop 1 target apps or Loop 2 factory). */
export interface LoopConfig {
  readonly source: SentrySourceConfig;
  readonly forge: GitHubForgeConfig;
  readonly runner: CloudflareSandboxConfig;
}

/** A loop's Sentry source: the projects to watch and the monitors whose issues to take. */
export function sentry(options: {
  readonly projects: readonly string[];
  readonly takeIssuesFrom?: readonly string[];
  readonly only?: SentrySourceConfig["only"];
}): SentrySourceConfig {
  if (options.projects.length === 0) {
    throw new Error("Invalid sentry() source: list at least one project");
  }
  return {
    kind: "sentry",
    projects: options.projects,
    takeIssuesFrom: options.takeIssuesFrom ?? ["Issue Stream"],
    only: options.only ?? { seenAtLeast: 3, within: "1 hour" },
  };
}

/** A loop's GitHub forge. */
export function github(options: { readonly repos?: readonly string[] } = {}): GitHubForgeConfig {
  return { kind: "github", ...(options.repos ? { repos: options.repos } : {}) };
}

/** A loop's Cloudflare Container sandbox. */
export function cloudflareSandbox(): CloudflareSandboxConfig {
  return { kind: "cloudflare-sandbox" };
}

/** Top-level factory configuration authored in factory.config.ts. */
export interface FactoryConfig {
  /** The Sentry organization every loop's projects live in, and where the factory reports. */
  readonly sentryOrg: string;
  readonly provider: ModelProviderConfig;
  readonly agents?: Partial<Record<AgentRole, AgentOverrideConfig>>;
  readonly loops: Readonly<Record<string, LoopConfig>>;
  readonly rules: FactoryRulesConfig;
}

const USD_STRING_PATTERN = /^\$(\d+)(?:\.(\d{1,6}))?$/;

/** Parses a "$amount" string into integer microdollars without floating-point rounding. */
export function parseUsdToMicros(amount: UsdAmountString): UsdMicros {
  const match = USD_STRING_PATTERN.exec(amount.trim());
  if (!match) {
    throw new Error(
      `Invalid USD amount: expected "$<digits>[.<1-6 digits>]", received "${amount}"`,
    );
  }
  const wholePart = Number(match[1]);
  const fractionalRaw = match[2] ?? "";
  const fractionalPadded = fractionalRaw.padEnd(6, "0");
  const totalMicros = wholePart * MICROS_PER_USD + Number(fractionalPadded);
  return asUsdMicros(totalMicros);
}

/** Formats integer microdollars into a human-readable "$X.XX" string. */
export function formatMicrosToUsd(micros: UsdMicros): string {
  const whole = Math.floor(micros / MICROS_PER_USD);
  const remainder = micros % MICROS_PER_USD;
  if (remainder === 0) {
    return `$${whole}.00`;
  }
  const sixDigits = String(remainder).padStart(6, "0");
  const trimmed = sixDigits.replace(/0+$/, "");
  const paddedToTwo = trimmed.length < 2 ? trimmed.padEnd(2, "0") : trimmed;
  return `$${whole}.${paddedToTwo}`;
}

/** Creates the default OpenRouter model provider configuration with data_collection set to deny. */
export function openrouter(options?: { readonly baseUrlEnv?: string }): ModelProviderConfig {
  return {
    kind: "openrouter",
    baseUrlEnv: options?.baseUrlEnv ?? "MODEL_BASE_URL",
    dataCollection: "deny",
  };
}

/** Validates and returns a typed factory configuration object. */
export function defineFactory(config: FactoryConfig): FactoryConfig {
  if (!Number.isSafeInteger(config.rules.reviewSlots) || config.rules.reviewSlots < 1) {
    throw new Error(
      `Invalid factory rules: reviewSlots must be an integer >= 1, received ${config.rules.reviewSlots}`,
    );
  }
  const dailySpendMicros = parseUsdToMicros(config.rules.dailySpend);
  if (dailySpendMicros <= 0) {
    throw new Error(
      `Invalid factory rules: dailySpend must be > $0, received "${config.rules.dailySpend}"`,
    );
  }
  const ticketBudgetMicros = parseUsdToMicros(config.rules.ticketBudget);
  if (ticketBudgetMicros <= 0) {
    throw new Error(
      `Invalid factory rules: ticketBudget must be > $0, received "${config.rules.ticketBudget}"`,
    );
  }
  if (Object.keys(config.loops).length === 0) {
    throw new Error("Invalid factory config: at least one loop must be configured");
  }
  return config;
}
