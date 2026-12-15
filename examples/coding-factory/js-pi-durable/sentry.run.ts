import { passphraseEncryption } from "alchemy/State/PassphraseEncryption";
import { Layer } from "effect";

import config, { pagination } from "./factory.config.ts";
import { r2State } from "./infra/r2-state.ts";
import { setupStack } from "./infra/sentry-setup.ts";
import type { Setup } from "./infra/sentry-setup.ts";

// Only this stack can change these settings. Deploying the Worker does not run it.
// sentry-manual: monitor-evidence
// coding-factory-fixture-prod
const projectId = "4512575495143424";
export const setup = {
  FixtureSources: {
    projectId,
    adopt: true,
    remoteId: "1579718",
    settings: {
      kind: "mapping",
      // getsentry/coding-factory-fixture
      repositoryId: "8605349",
      integrationId: "2933",
      stackRoot: "",
      sourceRoot: "",
      defaultBranch: "main",
    },
  },
  IncorrectBookPages: {
    projectId,
    settings: {
      kind: "monitor",
      name: "Incorrect book pages",
      enabled: true,
      event: "trace_item_span",
      aggregate: "count()",
      query: `span.op:${pagination.operation} books.outcome:incorrect`,
      environment: pagination.environment,
      timeWindow: 3600,
      trigger: "gt",
      threshold: 0,
      extrapolationMode: "unknown",
    },
  },
} satisfies Setup;
// sentry-manual-end

export default setupStack(
  config.sentryOrg,
  setup,
  r2State({ bucket: "coding-factory-alchemy-state" }).pipe(
    Layer.provide(passphraseEncryption().pipe(Layer.orDie))
  )
);
