import { parseArgs } from "node:util";

import { Effect } from "effect";

import factory, { hosting } from "../factory.config.ts";
import { deployment, stageCredentials } from "../infra/deployment.ts";

const { values } = parseArgs({ options: { stage: { type: "string" } } });
if (values.stage === undefined) {
  throw new Error("Use pnpm stage:check --stage prod or --stage pr-<number>.");
}

const target = deployment(factory, hosting, values.stage);
const { origin, config, teamSlug } = target;
console.log(`Worker       ${origin}
OAuth return ${origin}/api/factory/callback
Health       ${origin}/api/health
State        ${hosting.stateBucket}
Telemetry    ${config.sentryOrg}/${hosting.telemetryProject}
Assign to    #${teamSlug}
Budget       ${config.rules.ticketBudget} per attempt, ${config.rules.dailySpend} per day, ${config.rules.reviewSlots} review slot${config.rules.reviewSlots === 1 ? "" : "s"}`);
for (const [name, { source, forge, releaseCheck }] of Object.entries(
  config.loops
)) {
  console.log(
    `${name}         ${source.projects.join(", ")} → ${forge.repos.join(", ")}`
  );
  if (source.kind === "sentry") {
    console.log(
      `  Alerts     ${source.takeIssuesFrom.join(", ") || "off (assign issues manually)"}`
    );
  }
  console.log(
    `  Release    ${releaseCheck?.label ?? "no production check configured"}`
  );
}
try {
  const { route, operator } = await Effect.runPromise(stageCredentials(target));
  console.log(`Models       ${route}
Operator     ${operator || "webhooks only"}
Local settings passed. Run stage:plan with the same stage to check remote resources.`);
} catch (error) {
  console.error(
    error instanceof Error ? error.message : "Unable to load stage settings"
  );
  process.exitCode = 1;
}
