// Read-only operator commands. The agents' sandbox never receives the operator's token.
import { execFileSync } from "node:child_process";

import { z } from "zod";

import factory, { hosting } from "../factory.config.ts";
import { hasText } from "../src/core/text.ts";

const [command, ticket] = process.argv.slice(2);
if (
  !hasText(ticket) ||
  !/^[A-Z0-9_-]+-[A-Z0-9]+$/u.test(ticket) ||
  !["costs", "conversation"].includes(command ?? "")
) {
  throw new Error(
    "Use node scenarios/inspect.ts <conversation|costs> <ticket-key>"
  );
}

// sentry-manual: operator-evidence
const cost = (value: unknown) =>
  typeof value === "number" ? value.toFixed(6) : "unknown";

if (command === "conversation") {
  execFileSync(
    "sentry",
    ["agent-conversation", "view", `${factory.sentryOrg}/${ticket}`],
    { stdio: "inherit" }
  );
} else {
  // Chat spans are the individual charges. Adding their parent agent spans would count twice.
  const params = new URLSearchParams({
    dataset: "spans",
    project: hosting.telemetryProject,
    statsPeriod: "7d",
    query: `gen_ai.conversation.id:${ticket} span.op:gen_ai.chat`,
  });
  for (const field of [
    "gen_ai.agent.name",
    "count()",
    "sum(gen_ai.cost.total_tokens)",
    "sum(gen_ai.usage.total_tokens)",
  ]) {
    params.append("field", field);
  }
  const path = `organizations/${factory.sentryOrg}/events/?${params.toString()}`;
  const { data } = z
    .object({ data: z.array(z.record(z.string(), z.unknown())) })
    .parse(
      JSON.parse(execFileSync("sentry", ["api", path], { encoding: "utf-8" }))
    );
  if (!data.length) {
    throw new Error("No recorded model calls in the last seven days");
  }

  console.table(
    data.map((row: Record<string, unknown>) => ({
      role: row["gen_ai.agent.name"],
      calls: row["count()"],
      tokens: row["sum(gen_ai.usage.total_tokens)"],
      estimatedUSD: cost(row["sum(gen_ai.cost.total_tokens)"]),
    }))
  );
}
// sentry-manual-end
