import type {
  defineAgentRuntime,
  defineForge,
  defineRunner,
  defineSource,
  Reaction,
  Step,
  Tool,
} from "./extensions.ts";
import { MICROS_PER_USD, asUsdMicros } from "./factory-types.ts";
import type {
  FactoryStage,
  UsdAmountString,
  UsdMicros,
} from "./factory-types.ts";
import type { ReleaseCheck } from "./production.ts";

/** Cost, concurrency, and review limits enforced by the factory Capacity object. */
export interface FactoryRulesConfig {
  readonly reviewSlots: number;
  readonly dailySpend: UsdAmountString;
  readonly ticketBudget: UsdAmountString;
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
  readonly only: {
    readonly seenAtLeast: number;
    readonly within: "1 hour" | "1 day";
  };
}

/** Repositories this loop may change. A code mapping cannot grant access. */
export interface GitHubForgeConfig {
  readonly kind: "github";
  readonly repos: readonly string[];
}

/** Where a loop's code runs: pi-env's daemon in the stage's Cloudflare Container. */
export interface CloudflareSandboxConfig {
  readonly kind: "cloudflare-sandbox";
}

/** Configuration for one autonomous loop (e.g. Loop 1 target apps or Loop 2 factory). */
export interface LoopConfig {
  readonly source: SentrySourceConfig | ReturnType<typeof defineSource>;
  readonly forge: GitHubForgeConfig | ReturnType<typeof defineForge>;
  readonly runner: CloudflareSandboxConfig | ReturnType<typeof defineRunner>;
  readonly runtime?: ReturnType<typeof defineAgentRuntime>;
  /** The reference monitor and evidence query require loops named apps and factory. Set this on factory. */
  readonly reviewStoppedTickets?: boolean;
  readonly releaseCheck?: ReleaseCheck;
  readonly afterFix?: readonly Step[];
  readonly reactions?: readonly Reaction[];
}

/** A loop's Sentry source: the projects to watch and the monitors whose issues to take. */
export const sentry = (options: {
  readonly projects: readonly string[];
  readonly takeIssuesFrom?: readonly string[];
  readonly only?: SentrySourceConfig["only"];
}): SentrySourceConfig => {
  if (options.projects.length === 0) {
    throw new Error("Invalid sentry() source: list at least one project");
  }
  return {
    kind: "sentry",
    projects: options.projects,
    takeIssuesFrom: options.takeIssuesFrom ?? ["Issue Stream"],
    only: options.only ?? { seenAtLeast: 3, within: "1 hour" },
  };
};

/** A loop's GitHub forge. */
export const github = ({
  repos,
}: Pick<GitHubForgeConfig, "repos">): GitHubForgeConfig => {
  if (repos.length === 0) {
    throw new Error("Invalid github() forge: list at least one repository");
  }
  return { kind: "github", repos };
};

/** A loop's Cloudflare Container sandbox. */
export const cloudflareSandbox = (): CloudflareSandboxConfig => ({
  kind: "cloudflare-sandbox",
});

/** Top-level factory configuration authored in factory.config.ts. */
export interface FactoryConfig {
  /** The Sentry organization for built-in sources, sign-in and factory telemetry. */
  readonly sentryOrg: string;
  readonly extensionSecrets?: readonly string[];
  readonly tools?: readonly Tool[];
  readonly loops: Readonly<Record<string, LoopConfig>>;
  readonly rules: FactoryRulesConfig;
}

/** Preview stages never review production tickets or need access to the Factory repository. */
export const factoryForStage = (
  config: FactoryConfig,
  stage: FactoryStage
): FactoryConfig =>
  stage === "prod"
    ? config
    : {
        ...config,
        loops: Object.fromEntries(
          Object.entries(config.loops).filter(
            ([, loop]) => loop.reviewStoppedTickets !== true
          )
        ),
      };

/** Repositories served by the stage's GitHub App. */
export const githubRepositories = (
  config: FactoryConfig
): ReadonlySet<string> =>
  new Set(
    Object.values(config.loops).flatMap((loop) =>
      loop.forge.kind === "github" ? loop.forge.repos : []
    )
  );

const USD_STRING_PATTERN = /^\$(?<dollars>\d+)(?:\.(?<fraction>\d{1,6}))?$/u;

/** Parses a "$amount" string into integer microdollars without floating-point rounding. */
export const parseUsdToMicros = (amount: UsdAmountString): UsdMicros => {
  const match = USD_STRING_PATTERN.exec(amount.trim());
  if (!match) {
    throw new Error(
      `Invalid USD amount: expected "$<digits>[.<1-6 digits>]", received "${amount}"`
    );
  }
  const wholePart = Number(match.groups?.dollars);
  const fractionalRaw = match.groups?.fraction ?? "";
  const fractionalPadded = fractionalRaw.padEnd(6, "0");
  const totalMicros = wholePart * MICROS_PER_USD + Number(fractionalPadded);
  return asUsdMicros(totalMicros);
};

/** Formats integer microdollars into a human-readable "$X.XX" string. */
export const formatMicrosToUsd = (micros: UsdMicros): string => {
  const whole = Math.floor(micros / MICROS_PER_USD);
  const remainder = micros % MICROS_PER_USD;
  if (remainder === 0) {
    return `$${whole}.00`;
  }
  const sixDigits = String(remainder).padStart(6, "0");
  const trimmed = sixDigits.replace(/0+$/u, "");
  const paddedToTwo = trimmed.length < 2 ? trimmed.padEnd(2, "0") : trimmed;
  return `$${whole}.${paddedToTwo}`;
};

const validateLimits = (config: FactoryConfig) => {
  if (
    !Number.isSafeInteger(config.rules.reviewSlots) ||
    config.rules.reviewSlots < 1
  ) {
    throw new Error(
      `Invalid factory rules: reviewSlots must be an integer >= 1, received ${config.rules.reviewSlots}`
    );
  }
  const dailySpendMicros = parseUsdToMicros(config.rules.dailySpend);
  if (dailySpendMicros <= 0) {
    throw new Error(
      `Invalid factory rules: dailySpend must be > $0, received "${config.rules.dailySpend}"`
    );
  }
  const ticketBudgetMicros = parseUsdToMicros(config.rules.ticketBudget);
  if (ticketBudgetMicros <= 0) {
    throw new Error(
      `Invalid factory rules: ticketBudget must be > $0, received "${config.rules.ticketBudget}"`
    );
  }
};

/** Validates and returns a typed factory configuration object. */
const checkNames = (
  items: readonly { name: string }[],
  used = new Set<string>()
) => {
  for (const { name } of items) {
    if (!/^[a-z][a-z0-9_-]{0,63}$/u.test(name) || used.has(name)) {
      throw new Error(`Invalid or duplicate factory extension name: ${name}`);
    }
    used.add(name);
  }
};

const validateTargets = (loop: LoopConfig, watched: Set<string>) => {
  const { source, forge, releaseCheck } = loop;
  if (source.kind === "sentry") {
    for (const project of source.projects) {
      if (!/^[\w.-]+$/u.test(project) || watched.has(project)) {
        throw new Error(
          `Expected a unique Sentry project slug per loop. Check "${project}".`
        );
      }
      watched.add(project);
    }
  }
  if (
    forge.kind === "github" &&
    forge.repos.some((repo) => !/^[\w-]+\/[\w.-]+$/u.test(repo))
  ) {
    throw new Error("Use owner/repository for every GitHub repository.");
  }
  if (
    releaseCheck &&
    (source.kind !== "sentry" ||
      !source.projects.includes(releaseCheck.project) ||
      !forge.repos.includes(releaseCheck.repo))
  ) {
    throw new Error(
      `Release check "${releaseCheck.label}" must target a project and repository in its loop.`
    );
  }
};

export const defineFactory = (config: FactoryConfig): FactoryConfig => {
  validateLimits(config);
  if (Object.keys(config.loops).length === 0) {
    throw new Error(
      "Invalid factory config: at least one loop must be configured"
    );
  }
  if (!/^[\w-]+$/u.test(config.sentryOrg)) {
    throw new Error("Use a Sentry organization slug, not a URL.");
  }
  const watched = new Set<string>();
  const routes = new Set(["sentry", "github", "trace"]);
  const forges = new Set<LoopConfig["forge"]>();

  checkNames(
    config.tools ?? [],
    new Set([
      "read",
      "bash",
      "edit",
      "write",
      "grep",
      "find",
      "ls",
      "submit_fix",
      "submit_review",
      "submit_triage",
    ])
  );
  for (const name of config.extensionSecrets ?? []) {
    if (!/^[A-Z][A-Z0-9_]*$/u.test(name)) {
      throw new Error(`Invalid extension secret name: ${name}`);
    }
  }
  for (const loop of Object.values(config.loops)) {
    validateTargets(loop, watched);
    checkNames(loop.afterFix ?? []);
    checkNames(loop.reactions ?? []);
    for (const adapter of [loop.source, loop.forge]) {
      if (adapter.kind !== "custom") {
        continue;
      }
      if (adapter === loop.forge && forges.has(adapter)) {
        continue;
      }
      if (
        !/^[a-z][a-z0-9-]{0,63}$/u.test(adapter.name) ||
        routes.has(adapter.name)
      ) {
        throw new Error(
          `Choose a unique webhook route for each source and forge. Cannot register "${adapter.name}".`
        );
      }
      routes.add(adapter.name);
    }
    forges.add(loop.forge);
    if (loop.forge.kind === "custom" && loop.runner.kind !== "custom") {
      throw new Error(
        "A custom forge needs a runner that can check out its repositories."
      );
    }
  }
  return config;
};
